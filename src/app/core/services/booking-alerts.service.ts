import { Injectable, signal, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';

type AlertKind = 'NEW_BOOKING_OFFER' | 'DRIVER_ASSIGNED' | 'BOOKING_ASSIGNED' | 'TIP_REQUESTED' | 'TIP_APPROVED' | 'TIP_DECLINED' | 'NO_DRIVER_AVAILABLE' | 'OFFER_REJECTED' | 'OFFER_DECLINED';

@Injectable({providedIn: 'root'})
export class BookingAlertsService {
  private readonly driver = false;
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly api = environment.serverApi + '/api/v1/notifications/devices';
  private readonly browser = typeof window !== 'undefined';
  private readonly supported = this.browser && window.isSecureContext &&
    'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
  readonly account = signal<number | undefined>(undefined);
  readonly banner = signal<{ title: string; id: number; kind: AlertKind } | null>(null);
  readonly promptLater = signal(this.browser && sessionStorage.getItem('booking-alerts-later')==='yes');
  dismissPrompt() {
    this.promptLater.set(true);
    sessionStorage.setItem('booking-alerts-later','yes');
  }
  readonly permission = signal(this.supported ? Notification.permission : 'unsupported');
  readonly problem = signal('');
  private audio?: AudioContext;
  private timer?: number;
  private seen = new Map<string, number>();
  private sdk?: Promise<any>;
  private messaging: any;
  private activeToken = '';
  private registering = false;

  constructor() {
    if (!this.browser) return;
    // Browsers require an interaction before foreground sounds are allowed.
    const unlock = () => {
      if (!window.AudioContext) return;
      this.audio ??= new AudioContext();
      if (this.audio.state === 'suspended') void this.audio.resume().catch(() => {});
    };
    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('keydown', unlock, true);
  }

  private play(kind: AlertKind): void {
    const ctx = this.audio;
    if (!ctx || ctx.state !== 'running') return;
    const notes = ['TIP_DECLINED','OFFER_REJECTED','OFFER_DECLINED'].includes(kind) ? [784,659,523] : kind.startsWith('TIP_') ? [880,1175,880,1319] : kind === 'NEW_BOOKING_OFFER' ? [659, 880, 1175, 0, 659, 880, 1175] : [523, 659, 784, 1047];
    notes.forEach((hz, index) => {
      if (!hz) return;
      const start = ctx.currentTime + index * 0.16;
      const end = start + (index === notes.length - 1 ? 0.55 : 0.24);
      const tone = ctx.createOscillator();
      const volume = ctx.createGain();
      tone.frequency.value = hz;
      volume.gain.setValueAtTime(0, start);
      volume.gain.linearRampToValueAtTime(0.19, start + 0.014);
      volume.gain.exponentialRampToValueAtTime(0.0001, end);
      tone.connect(volume).connect(ctx.destination);
      tone.start(start);
      tone.stop(end);
    });
  }

  notify(kind: AlertKind, bookingId: unknown, amount?: unknown): void {
    const id = Number(bookingId);
    if (!this.browser || !this.account() || !Number.isSafeInteger(id) || id <= 0) return;
    if (this.driver ? !['NEW_BOOKING_OFFER','BOOKING_ASSIGNED','OFFER_DECLINED','TIP_APPROVED','TIP_DECLINED'].includes(kind) : !['DRIVER_ASSIGNED','NO_DRIVER_AVAILABLE','OFFER_REJECTED','TIP_REQUESTED'].includes(kind)) return;
    const key = kind + ':' + id;
    const now = Date.now();
    for (const [k, until] of this.seen) if (until <= now) this.seen.delete(k);
    if (this.seen.has(key)) return;
    this.seen.set(key, now + 60000);
    this.play(kind);
    const titles:Record<AlertKind,string> = {
      NEW_BOOKING_OFFER:'New booking request', BOOKING_ASSIGNED:'Booking confirmed',
      DRIVER_ASSIGNED:'Your driver accepted the booking', NO_DRIVER_AVAILABLE:'No driver accepted your booking', OFFER_REJECTED:'One driver declined your request',
      OFFER_DECLINED:'Offer declined', TIP_REQUESTED:'Optional tip requested · ₹' + Number(amount),
      TIP_APPROVED:'Tip confirmed · ₹' + Number(amount), TIP_DECLINED:'Customer declined the tip'
    };
    this.banner.set({kind,id,title:titles[kind]});
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.banner.set(null), 6500);
  }

  open(): void {
    const alert = this.banner();
    if (!alert) return;
    this.banner.set(null);
    if (alert.kind === 'NEW_BOOKING_OFFER' || alert.kind === 'OFFER_DECLINED') void this.router.navigate(['/dashboard']);
    else if (this.driver) void this.router.navigate(['/jobs'], {queryParams: {jobId: alert.id}});
    else void this.router.navigate(['/track'], {queryParams: {bookingId: alert.id}});
  }

  session(userId?: number): void {
    if (!this.browser || !userId) return;
    this.account.set(userId);
    if (this.supported && Notification.permission === 'granted') void this.register();
  }

  async enable(): Promise<void> {
    if (!this.supported) return;
    this.dismissPrompt();
    try { this.permission.set(await Notification.requestPermission()); }
    catch { this.problem.set('Unable to request permission. Try again.'); return; }
    if (this.permission() === 'granted') await this.register();
  }

  private async loadMessaging(): Promise<any> {
    const win = window as any;
    for (const part of ['app', 'messaging']) {
      if (part === 'app' ? win.firebase?.initializeApp : win.firebase?.messaging) continue;
      await new Promise<void>((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://www.gstatic.com/firebasejs/9.23.0/firebase-' + part + '-compat.js';
        script.onload = () => resolve();
        script.onerror = () => reject(new Error('Firebase unavailable'));
        document.head.appendChild(script);
      });
    }
    const fb = win.firebase;
    if (!fb.apps.length) fb.initializeApp(environment.firebaseConfig);
    const messaging = fb.messaging();
    messaging.onMessage((payload: any) => {
      const data = payload.data;
      if (data?.type) this.notify(data.type, data.bookingId, data.amount);
    });
    return messaging;
  }

  private async register(): Promise<void> {
    const account = this.account();
    if (!account || this.registering || this.activeToken) return;
    this.registering = true;
    this.problem.set('');
    try {
      this.sdk ??= this.loadMessaging().catch(err => { this.sdk = undefined; throw err; });
      this.messaging = await this.sdk;
      const registration = await navigator.serviceWorker.register('/firebase-messaging-sw.js', {scope: '/firebase-cloud-messaging-push-scope/'});
      const token = await this.messaging.getToken({serviceWorkerRegistration: registration});
      if (!token || this.account() !== account) return;
      const key = 'rentron_push_installation';
      const deviceId = localStorage.getItem(key) || crypto.randomUUID();
      localStorage.setItem(key, deviceId);
      await firstValueFrom(this.http.post(this.api + '/register', {
        deviceToken: token, deviceId, platform: this.driver ? 'WEB_DRIVER' : 'WEB_CUSTOMER'
      }));
      if (this.account() === account) this.activeToken = token;
    } catch {
      this.problem.set('Push unavailable. Retry');
    } finally {
      this.registering = false;
    }
  }

  clear(): void {
    this.account.set(undefined);
    this.banner.set(null);
    this.seen.clear();
    if (this.activeToken) {
      this.http.delete(this.api, { params: { deviceToken: this.activeToken } }).subscribe({error: () => {}});
    }
    this.activeToken = '';
    if (this.messaging) void this.messaging.deleteToken().catch(() => {});
  }
}
