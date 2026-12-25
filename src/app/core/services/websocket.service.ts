import { Injectable, inject, PLATFORM_ID, OnDestroy } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { Subject, Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import { AuthService } from './auth.service';

export interface BookingLifecycleEvent {
  eventId?: string;
  bookingId: number;
  eventType: 
    | 'SEARCHING_DRIVER' 
    | 'DRIVER_ASSIGNED' 
    | 'DRIVER_ON_THE_WAY' 
    | 'ARRIVED' 
    | 'STARTED' 
    | 'DRIVER_LOCATION_UPDATED' 
    | 'COMPLETED' 
    | 'CANCELLED' 
    | 'NO_DRIVER_AVAILABLE'
    | 'BOOKING_CREATED'
    | string;
  timestamp?: string;
  version?: string;
  payload?: any;
}

@Injectable({
  providedIn: 'root'
})
export class WebSocketService implements OnDestroy {
  private readonly receivedIds = new Set<string>();
  private platformId = inject(PLATFORM_ID);
  private authService = inject(AuthService);

  private readonly baseUrl = environment.serverApi;
  private ws: WebSocket | null = null;
  private bookingEventSubject = new Subject<BookingLifecycleEvent>();
  private driverStatusSubject = new Subject<any>();
  driverStatus$: Observable<any> = this.driverStatusSubject.asObservable();
  private authOtpSubject = new Subject<any>();
  authOtp$: Observable<any> = this.authOtpSubject.asObservable();
  private activeSubscriptions = new Map<string, string>();
  private subCounter = 0;
  private reconnectTimer: any = null;
  private watchedBookingId: number | null = null;
  private sessionToken = '';
  private currentUserId?: number | string;
  private stompConnected = false;
  private heartbeatTimer: any = null;
  private reconnectDelayMs = 3000;
  private wakeListenersRegistered = false;

  bookingEvents$: Observable<BookingLifecycleEvent> = this.bookingEventSubject.asObservable();

  connect(userId?: number | string): void {
    if (!isPlatformBrowser(this.platformId)) return;

    const token = this.authService.getToken() || '';
    if (this.ws?.readyState === WebSocket.OPEN && this.sessionToken !== token) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
      this.stompConnected = false;
      this.stopHeartbeat();
      this.currentUserId = undefined;
    }
    if (userId) this.currentUserId = userId;
    this.registerWakeListeners();

    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      if (this.stompConnected) this.resubscribeAll();
      return;
    }

    const wsProtocol = this.baseUrl.startsWith('https') ? 'wss' : 'ws';
    const cleanBase = this.baseUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');

    // Primary Spring STOMP endpoint: /ws-rentron/websocket, fallback: /ws-rentron & driver gateway
    const candidateUrls: string[] = [
      `${wsProtocol}://${cleanBase}/ws-rentron/websocket`,
      `${wsProtocol}://${cleanBase}/ws-rentron`
    ];

    if (!cleanBase.includes('driver.rentron.in') && !cleanBase.includes('localhost')) {
      candidateUrls.push(
        'wss://driver.rentron.in/rentron-gateway/rentron-svc-backend-1.0-SNAPSHOT/ws-rentron/websocket',
        'wss://driver.rentron.in/rentron-gateway/rentron-svc-backend-1.0-SNAPSHOT/ws-rentron'
      );
    }

    let candidateIndex = 0;

    const tryConnect = (targetUrl: string) => {
      try {
        this.ws = new WebSocket(targetUrl);

        this.ws.onopen = () => {
          console.log('[Rentron WS] Transport connected to:', targetUrl);
          this.stompConnected = false;
          this.activeSubscriptions.clear();

          const token = this.authService.getToken();
          this.sessionToken = token || '';
          const authHeader = token ? `Authorization:Bearer ${token}\n` : '';

          // Send STOMP CONNECT; subscriptions wait for the CONNECTED frame so
          // authentication is settled before touching guarded topics.
          const connectFrame = `CONNECT\naccept-version:1.1,1.0\nheart-beat:10000,10000\n${authHeader}\n\u0000`;
          this.ws?.send(connectFrame);
        };

        this.ws.onmessage = (event) => {
          const raw: string = typeof event.data === 'string' ? event.data : '';
          if (!raw) return;
          const frames = raw.split('\u0000').filter(f => f.trim().length > 0);
          for (const frame of frames) {
            this.handleStompFrame(frame);
          }
        };

        this.ws.onerror = () => {
          candidateIndex++;
          if (candidateIndex < candidateUrls.length) {
            tryConnect(candidateUrls[candidateIndex]);
          } else {
            console.warn('[Rentron WS] WebSocket connection failed. Using REST polling fallback.');
          }
        };

        this.ws.onclose = () => {
          this.ws = null;
          this.stompConnected = false;
          this.activeSubscriptions.clear();
          this.stopHeartbeat();
          this.scheduleReconnect();
        };
      } catch (e) {
        candidateIndex++;
        if (candidateIndex < candidateUrls.length) {
          tryConnect(candidateUrls[candidateIndex]);
        }
      }
    };

    tryConnect(candidateUrls[0]);
  }

  private handleStompFrame(frame: string): void {
    try {
      const command = frame.split('\n', 1)[0].trim();

      if (command === 'CONNECTED') {
        console.log('[Rentron WS] STOMP session established');
        this.stompConnected = true;
        this.reconnectDelayMs = 3000;
        this.startHeartbeat();
        this.resubscribeAll();
        return;
      }

      if (command === 'ERROR') {
        console.error('[Rentron WS] STOMP ERROR frame from server:', frame);
        return;
      }

      if (!frame.includes('{')) return;
      const jsonStart = frame.indexOf('{');
      const jsonEnd = frame.lastIndexOf('}');
      if (jsonStart === -1 || jsonEnd === -1) return;

      const data = JSON.parse(frame.substring(jsonStart, jsonEnd + 1));

      if (data && (data.type === 'AUTH_OTP' || data.eventType === 'AUTH_OTP')) {
        this.authOtpSubject.next(data);
      }

      if (data && (data.eventType === 'DRIVER_ONLINE' || data.eventType === 'DRIVER_OFFLINE' || data.type === 'DRIVER_ONLINE' || data.type === 'DRIVER_OFFLINE' || frame.includes('/topic/drivers/status'))) {
        this.driverStatusSubject.next(data);
      }

      if (data && (data.eventType || data.bookingId || data.type)) {
        if (data.eventId) {
          if (this.receivedIds.has(data.eventId)) return;
          this.receivedIds.add(data.eventId);
          if (this.receivedIds.size > 128) this.receivedIds.delete(this.receivedIds.values().next().value!);
        }
        const mappedEvent: BookingLifecycleEvent = {
          eventId: data.eventId,
          bookingId: data.bookingId || (data.payload && data.payload.bookingId),
          eventType: data.eventType || data.type || data.status,
          timestamp: data.timestamp || new Date().toISOString(),
          version: data.version || '1.0',
          payload: data.payload || data
        };
        this.bookingEventSubject.next(mappedEvent);
      }
    } catch (err) {
      console.error('[Rentron WS] Frame parse error:', err);
    }
  }

  private resubscribeAll(): void {
    if (this.watchedBookingId) {
      this.sendSubscribe(`/topic/booking/${this.watchedBookingId}`);
    }
    this.sendSubscribe('/topic/drivers/status');

    if (this.sessionToken && this.currentUserId) {
      this.sendSubscribe(`/topic/user-events/${this.currentUserId}`);
    }
  }

  // STOMP heartbeat (bare EOL); also keeps reverse proxies (nginx ~60s idle
  // timeout) from silently killing the connection.
  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try { this.ws.send('\n'); } catch (_) {}
      }
    }, 10000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 1.5, 30000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.ws) {
        this.connect(this.currentUserId);
      }
    }, delay);
  }

  private registerWakeListeners(): void {
    if (this.wakeListenersRegistered || typeof window === 'undefined') return;
    this.wakeListenersRegistered = true;

    const reviveNow = () => {
      if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        this.reconnectDelayMs = 3000;
        this.connect(this.currentUserId);
      }
    };

    window.addEventListener('online', reviveNow);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reviveNow();
    });
    document.addEventListener('resume', reviveNow); // Cordova foreground event
  }

  subscribeToDriverStatus(): void {
    const destination = '/topic/drivers/status';
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendSubscribe(destination);
    }
  }

  subscribeToBooking(bookingId: number): void {
    this.watchedBookingId = bookingId;
    const destination = `/topic/booking/${bookingId}`;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendSubscribe(destination);
    } else {
      this.connect();
    }
  }

  unsubscribeFromBooking(bookingId: number): void {
    if (this.watchedBookingId === bookingId) {
      this.watchedBookingId = null;
    }
    const destination = `/topic/booking/${bookingId}`;
    const subId = this.activeSubscriptions.get(destination);
    if (subId && this.ws && this.ws.readyState === WebSocket.OPEN) {
      const unsubFrame = `UNSUBSCRIBE\nid:${subId}\n\n\u0000`;
      this.ws.send(unsubFrame);
      this.activeSubscriptions.delete(destination);
    }
  }

  private sendSubscribe(destination: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.activeSubscriptions.has(destination)) return;

    const subId = `sub-${this.subCounter++}`;
    this.activeSubscriptions.set(destination, subId);
    const subFrame = `SUBSCRIBE\nid:${subId}\ndestination:${destination}\n\n\u0000`;
    this.ws.send(subFrame);
    console.log('[Rentron WS] Subscribed to:', destination);
  }

  disconnect(): void {
    this.currentUserId = undefined;
    this.sessionToken = '';
    this.stompConnected = false;
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.activeSubscriptions.clear();
    this.watchedBookingId = null;
  }

  ngOnDestroy(): void {
    this.disconnect();
  }
}
