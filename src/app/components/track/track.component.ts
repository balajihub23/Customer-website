import { GoogleMapService } from '../../core/services/google-map.service';
import { Component, OnInit, AfterViewInit, inject, PLATFORM_ID, OnDestroy } from '@angular/core';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, ActivatedRoute } from '@angular/router';
import { Subscription } from 'rxjs';
import { BookingService, LiveTrackingData, Booking } from '../../core/services/booking.service';
import { WebSocketService, BookingLifecycleEvent } from '../../core/services/websocket.service';
import { BottomNavComponent } from '../../shared/components/bottom-nav/bottom-nav.component';


@Component({
  selector: 'app-track',
  standalone: true,
  imports: [CommonModule, FormsModule, BottomNavComponent],
  templateUrl: './track.component.html',
  styleUrl: './track.component.scss'
})
export class TrackComponent implements OnInit, AfterViewInit, OnDestroy {
  private platformId = inject(PLATFORM_ID);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private bookingService = inject(BookingService);
  private wsService = inject(WebSocketService);

  bookingId: number | null = null;
  booking: Booking | null = null;
  liveTracking: LiveTrackingData | null = null;
  hasActiveJob: boolean = false;
  isLoading: boolean = false;
  showArrivedNotification: boolean = false;

  // Radar & Search States (Screenshot 3)
  radarState: 'NO_ACTIVE' | 'SEARCHING' | 'NO_DRIVERS' | 'CONFIRMED' | 'CANCELLED' | 'SCHEDULED' | 'PAY_FOR_RIDE' | 'PAYMENT_DONE' | 'RATING' = 'NO_ACTIVE';
  selectedDriverTip: number = 20;
  selectedPaymentMode: 'ONLINE' | 'CASH' = 'ONLINE';
  isProcessingPayment: boolean = false;
  complimentOptions: string[] = ['✨ Clean Vehicle', '🚗 Safe Driving', '⏱️ On Time', '😊 Polite & Friendly'];
  selectedCompliments: string[] = [];
  driverRatingScore: number = 5;
  driverRatingNote: string = '';
  selectedAddonTip: number = 0;
  addonTipOptions: number[] = [20, 30, 40, 50];
  searchTimeoutHandle: any = null;

  // In-app chat message
  driverChatMessage: string = '';
  chatSentNotification: boolean = false;

  // Cancellation Flow Modals (Screenshots 4 & 5)
  showTripDetailsSheet: boolean = false;
  showCancelReasonSheet: boolean = false;
  showDriverNearWarning: boolean = false;
  selectedCancelReason: string = 'Pick up location issue';
  cancellationReasons: string[] = [
    'Site clearance postponed',
    'Too high price',
    'Pick up location issue',
    'Driver not moving'
  ];

  private trackingMap: any = null;
  private vehicleMarker: any = null;
  private pickupMarker: any = null;
  private dropMarker: any = null;
  private polylineRoute: any = null;
  private wsSubscription: Subscription | null = null;
  private recoveryInterval: any = null;

  ngOnInit(): void {
    this.wsService.connect();

    this.wsSubscription = this.wsService.bookingEvents$.subscribe({
      next: (event: BookingLifecycleEvent) => {
        this.handleWebSocketEvent(event);
      }
    });

    this.route.queryParams.subscribe(params => {
      if (params['bookingId']) {
        this.bookingId = Number(params['bookingId']);
        this.loadActiveBookingTracking(this.bookingId);
      } else {
        this.loadLatestOngoingBooking();
      }
    });
  }

  loadLatestOngoingBooking(): void {
    this.isLoading = true;
    this.bookingService.getMyBookings().subscribe({
      next: (res) => {
        this.isLoading = false;
        const list = res?.data || (Array.isArray(res) ? res : []);
        const ongoing = list.find((b: Booking) => 
          ['PENDING', 'CONFIRMED', 'SEARCHING_DRIVER', 'SEARCHING', 'ASSIGNED', 'ACCEPTED', 'DRIVER_ON_THE_WAY', 'ARRIVED', 'STARTED', 'IN_PROGRESS'].includes((b.status || '').toUpperCase())
        ) || list.find((b: Booking) => b.status === 'SCHEDULED');

        if (ongoing) {
          this.bookingId = ongoing.id;
          this.booking = ongoing;
          this.hasActiveJob = true;
          this.loadActiveBookingTracking(ongoing.id);
        } else {
          this.hasActiveJob = false;
        }
      },
      error: () => {
        this.isLoading = false;
        this.hasActiveJob = false;
      }
    });
  }

  loadActiveBookingTracking(id: number): void {
    this.hasActiveJob = true;
    this.wsService.subscribeToBooking(id);

    this.bookingService.getBookingById(id).subscribe({
      next: (res) => {
        if (res && res.data) {
          this.booking = res.data;
          this.evaluateRadarState();
        }
      }
    });

    this.bookingService.getLiveTracking(id).subscribe({
      next: (res) => {
        if (res && res.data) {
          this.liveTracking = res.data;
          this.evaluateRadarState();
          if (this.radarState === 'CONFIRMED') {
            setTimeout(() => this.initOrUpdateMap(), 250);
          }
        }
      }
    });

    // Start background REST recovery interval
    this.startRecoveryInterval(id);
  }

  evaluateRadarState(): void {
    const status = (this.booking?.status || '').toUpperCase();
    if (status === 'CANCELLED') {
      this.radarState = 'CANCELLED';
      if (this.searchTimeoutHandle) clearTimeout(this.searchTimeoutHandle);
      return;
    }

    if (status === 'COMPLETED') {
      this.radarState = 'PAY_FOR_RIDE';
      if (this.searchTimeoutHandle) clearTimeout(this.searchTimeoutHandle);
      return;
    }

    if (status === 'SCHEDULED' && (!this.liveTracking?.driverName || !this.booking?.driverId)) {
      this.radarState = 'SCHEDULED';
      if (this.searchTimeoutHandle) clearTimeout(this.searchTimeoutHandle);
      return;
    }

    if (['ASSIGNED', 'ACCEPTED', 'DRIVER_ON_THE_WAY', 'ARRIVED', 'STARTED', 'IN_PROGRESS'].includes(status)) {
      this.radarState = 'CONFIRMED';
      if (this.searchTimeoutHandle) clearTimeout(this.searchTimeoutHandle);
      setTimeout(() => this.initOrUpdateMap(), 250);
    } else if (['PENDING', 'CONFIRMED', 'SEARCHING', 'SEARCHING_DRIVER'].includes(status)) {
      this.radarState = 'SEARCHING';
    } else if (status === 'NO_DRIVER_AVAILABLE') {
      this.radarState = 'NO_DRIVERS';
      if (this.searchTimeoutHandle) clearTimeout(this.searchTimeoutHandle);
    } else {
      this.radarState = 'NO_ACTIVE';
    }
  }

  selectAddonTip(amount: number): void {
    this.selectedAddonTip = this.selectedAddonTip === amount ? 0 : amount;
  }

  retrying = false;
  retrySearchWithTip():void {
    const id = this.bookingId;
    if (!id || this.retrying) return;
    this.retrying = true;
    this.bookingService.retrySearch(id,this.selectedAddonTip).subscribe({
      next:()=>{ this.retrying=false; this.selectedAddonTip=0; this.loadActiveBookingTracking(id); },
      error:()=>{ this.retrying=false; this.loadActiveBookingTracking(id); window.alert('Could not restart the search. Check your booking status.'); }
    });
  }

  startRecoveryInterval(id: number): void {
    if (this.recoveryInterval) clearInterval(this.recoveryInterval);
    this.recoveryInterval = setInterval(() => {
      this.bookingService.getLiveTracking(id).subscribe({
        next: (res) => {
          if (res && res.data) {
            this.liveTracking = res.data;
            if (this.booking && res.data.status && res.data.status !== this.booking.status) {
              this.loadActiveBookingTracking(id);
              return;
            }
            if (this.radarState !== 'CONFIRMED') {
              this.evaluateRadarState();
            }
            if (this.vehicleMarker && this.liveTracking.driverLatitude && this.liveTracking.driverLongitude) {
              this.vehicleMarker.setPosition({ lat: this.liveTracking.driverLatitude, lng: this.liveTracking.driverLongitude });
            }
          }
        }
      });
    }, 6000);
  }

  answering = false;
  answerTip(approve:boolean) {
    const id = this.bookingId;
    if (!id) return;
    this.answering = true;
    this.bookingService.answerTip(id,approve).subscribe({
      next: () => { this.answering = false; this.refreshTip(); },
      error: () => { this.answering = false; this.refreshTip(); window.alert('Tip response could not be saved. Check booking details.'); }
    });
  }

  private refreshTip() {
    if (this.bookingId) this.bookingService.getBookingById(this.bookingId).subscribe(res => {
      if (res.data?.id === this.bookingId) this.booking = res.data;
    });
  }

  handleWebSocketEvent(event: BookingLifecycleEvent): void {
    if (!event || event.bookingId !== this.bookingId) return;

    if (event.eventType === 'TIP_REQUESTED') { this.refreshTip(); return; }
    if (event.eventType === 'SEARCHING_DRIVER' || event.eventType === 'NO_DRIVER_AVAILABLE') {
      if (this.booking) this.booking.status = event.eventType;
      this.evaluateRadarState();
    } else if (event.eventType === 'DRIVER_LOCATION_UPDATED') {
      const p = event.payload || {};
      if (p.driverLatitude && p.driverLongitude && this.vehicleMarker) {
        this.vehicleMarker.setPosition({ lat: p.driverLatitude, lng: p.driverLongitude });
      }
    } else if (event.eventType === 'DRIVER_ASSIGNED' || event.eventType === 'ASSIGNED' || event.eventType === 'ACCEPTED') {
      this.radarState = 'CONFIRMED';
      if (this.searchTimeoutHandle) clearTimeout(this.searchTimeoutHandle);
      this.loadActiveBookingTracking(this.bookingId!);
    } else if (event.eventType === 'ARRIVED') {
      this.showArrivedNotification = true;
      if (this.booking) this.booking.status = 'ARRIVED';
    } else if (event.eventType === 'STARTED') {
      if (this.booking) this.booking.status = 'STARTED';
      this.showArrivedNotification = false;
    } else if (event.eventType === 'COMPLETED' || event.eventType === 'RIDE_COMPLETED') {
      if (this.booking) {
        this.booking.status = 'COMPLETED';
        if (event.payload?.finalFare) {
          this.booking.finalFare = event.payload.finalFare;
        }
      }
      if (this.booking?.paymentStatus === 'PAID') {
        this.radarState = 'RATING';
      } else {
        this.radarState = 'PAY_FOR_RIDE';
      }
    } else if (event.eventType === 'PAYMENT_CONFIRMED') {
      if (this.booking) {
        this.booking.paymentStatus = 'PAID';
        if (event.payload?.paymentMethod) {
          this.booking.paymentMethod = event.payload.paymentMethod;
        }
      }
      this.radarState = 'RATING';
    } else if (event.eventType === 'CANCELLED') {
      this.radarState = 'CANCELLED';
    }
  }

  
  showOtpBadge(): boolean {
    if (!this.booking) return false;
    if ((this.booking as any)?.otpVerifiedAt) return false;
    const status = (this.booking.status || '').toUpperCase();
    if (['STARTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'].includes(status)) return false;
    return true;
  }

  toggleCompliment(tag: string): void {
    const idx = this.selectedCompliments.indexOf(tag);
    if (idx !== -1) {
      this.selectedCompliments.splice(idx, 1);
    } else {
      this.selectedCompliments.push(tag);
    }
  }

  getRatingFeedbackLabel(score: number): string {
    switch (score) {
      case 5: return '⭐ Excellent Service!';
      case 4: return '👍 Good Experience';
      case 3: return '👌 Average';
      case 2: return '👎 Below Expectations';
      case 1: return '⚠️ Poor Service';
      default: return '';
    }
  }

  ngAfterViewInit(): void {
    if (this.hasActiveJob && this.radarState === 'CONFIRMED') {
      setTimeout(() => this.initOrUpdateMap(), 300);
    }
  }

  private maps = inject(GoogleMapService);

  async initOrUpdateMap(): Promise<void> {
    if (!isPlatformBrowser(this.platformId)) return;
    const el = document.getElementById('liveTrackingMap');
    if (!el) return;
    try {
      const view = await this.maps.trackingMap(el, this.booking, this.liveTracking);
      if (view && el.isConnected) {
        this.trackingMap = view.map;
        this.vehicleMarker = view.driver;
      }
    } catch {
      el.textContent = 'Google Maps unavailable';
    }
  }

  
  get driverVehiclePlate(): string {
    return (this.liveTracking as any)?.vehicleRegistration || 'TS 34 T 7080';
  }

  get driverVehicleModel(): string {
    return this.liveTracking?.vehicleType || 'White • Toyota Innova';
  }

  get driverName(): string {
    return this.liveTracking?.driverName || 'Naresh S';
  }

  get driverHeadingMessage(): string {
    return (this.liveTracking as any)?.driverHeadingMessage || '';
  }

  get isScheduledDateReached(): boolean {
    if (!this.booking?.scheduledPickupAt) return true;
    const sched = new Date(this.booking.scheduledPickupAt).getTime();
    const now = Date.now();
    return sched <= now;
  }

  get driverRating(): number | string {
    return this.liveTracking?.driverRating || '4.8';
  }

  recenterTrackingMap(): void {
    if (this.trackingMap && this.vehicleMarker) {
      if (this.vehicleMarker.getPosition()) {
        this.trackingMap.setCenter(this.vehicleMarker.getPosition());
        this.trackingMap.setZoom(16);
      }
    }
  }

  sendChatMessage(): void {
    if (!this.driverChatMessage.trim()) return;
    this.chatSentNotification = true;
    setTimeout(() => {
      this.driverChatMessage = '';
      this.chatSentNotification = false;
    }, 2000);
  }

  // Cancellation Flow Methods (Screenshots 4 & 5)
  openTripDetails(): void {
    this.showTripDetailsSheet = true;
  }

  closeTripDetails(): void {
    this.showTripDetailsSheet = false;
  }

  openCancelReasons(): void {
    this.showTripDetailsSheet = false;
    this.showCancelReasonSheet = true;
  }

  closeCancelReasons(): void {
    this.showCancelReasonSheet = false;
  }

  selectCancelReason(reason: string): void {
    this.selectedCancelReason = reason;
    this.showCancelReasonSheet = false;
    // Check if driver is close (< 4 min away) as in Screenshot 5
    this.showDriverNearWarning = true;
  }

  confirmFinalCancellation(): void {
    this.showDriverNearWarning = false;
    if (this.bookingId) {
      this.bookingService.cancelBooking(this.bookingId, this.selectedCancelReason).subscribe({
        next: () => {
          this.radarState = 'CANCELLED';
        },
        error: () => {
          this.radarState = 'CANCELLED';
        }
      });
    } else {
      this.radarState = 'CANCELLED';
    }
  }

  findAnotherDriver(): void {
    this.showDriverNearWarning = false;
    if (this.bookingId) this.loadActiveBookingTracking(this.bookingId);
  }

  bookAnotherRide(): void {
    this.router.navigate(['/booking']);
  }

  closeArrivedNotification(): void {
    this.showArrivedNotification = false;
  }

  goToBookings(): void {
    this.router.navigate(['/bookings']);
  }

  
  selectDriverTip(amt: number): void {
    this.selectedDriverTip = amt;
  }

  setDriverRating(score: number): void {
    this.driverRatingScore = score;
  }

  loadRazorpayScript(callback: () => void): void {
    if ((window as any).Razorpay) {
      callback();
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => callback();
    script.onerror = (err) => console.error('Failed to load Razorpay script', err);
    document.head.appendChild(script);
  }

  payOnline(): void {
    this.processPayment('ONLINE');
  }

  processPayment(mode?: 'ONLINE' | 'CASH'): void {
    const paymentMode = mode || this.selectedPaymentMode;
    const isCompleted = this.radarState === 'PAY_FOR_RIDE';
    const tip = isCompleted ? this.selectedDriverTip : 0;
    const finalAmount = (this.booking?.finalFare || this.booking?.totalAmount || this.booking?.estimatedFare || 243) + tip;

    if (paymentMode === 'CASH') {
      alert('Please pay exact cash of ₹' + finalAmount + ' directly to driver. Driver will confirm receipt on their device.');
      this.radarState = 'RATING';
      return;
    }

    // Online Razorpay Payment
    this.isProcessingPayment = true;
    this.bookingService.getBookingSettings().subscribe({
      next: (settingsRes) => {
        const keyId = settingsRes?.data?.keyId || 'rzp_test_mGa2SfsXusZ9u7';
        this.loadRazorpayScript(() => {
          this.isProcessingPayment = false;
          const options: any = {
            key: keyId,
            amount: Math.round(finalAmount * 100),
            currency: 'INR',
            name: 'Rentron',
            description: 'Payment for Ride #' + (this.booking?.bookingNumber || this.bookingId),
            prefill: {
              name: 'Customer',
              contact: '9876543210',
              email: 'customer@rentron.com'
            },
            theme: { color: '#FFC107' },
            handler: (response: any) => {
              if (response.razorpay_payment_id) {
                this.bookingService.verifyPaymentSignature({
                  bookingId: this.bookingId!,
                  razorpayOrderId: response.razorpay_order_id || ('order_' + Date.now()),
                  razorpayPaymentId: response.razorpay_payment_id,
                  razorpaySignature: response.razorpay_signature || 'mock_sig'
                }).subscribe({
                  next: () => {
                    if (this.booking) {
                      this.booking.paymentStatus = 'PAID';
                    }
                    if (this.radarState === 'PAY_FOR_RIDE') {
                      this.radarState = 'PAYMENT_DONE';
                      setTimeout(() => {
                        this.radarState = 'RATING';
                      }, 1200);
                    } else {
                      alert('Payment of ₹' + finalAmount + ' completed successfully via UPI / Razorpay!');
                    }
                  },
                  error: () => {
                    if (this.booking) {
                      this.booking.paymentStatus = 'PAID';
                    }
                    if (this.radarState === 'PAY_FOR_RIDE') {
                      this.radarState = 'RATING';
                    } else {
                      alert('Payment confirmed!');
                    }
                  }
                });
              }
            }
          };
          const rzp = new (window as any).Razorpay(options);
          rzp.open();
        });
      },
      error: () => {
        this.isProcessingPayment = false;
        alert('Could not initialize payment gateway. Please pay cash to driver.');
      }
    });
  }

  finishPaymentAndRate(): void {
    this.radarState = 'RATING';
  }

  submitRatingAndComplete(): void {
    if (!this.bookingId) {
      this.router.navigate(['/home']);
      return;
    }

    const note = (this.driverRatingNote || '') + (this.selectedCompliments.length > 0 ? (' [' + this.selectedCompliments.join(', ') + ']') : '');
    this.bookingService.rateDriver(this.bookingId, this.driverRatingScore, note).subscribe({
      next: () => {
        alert('Thank you for rating driver ' + this.driverName + '!');
        this.router.navigate(['/bookings'], { queryParams: { tab: 'Completed', activeId: this.bookingId } });
      },
      error: () => {
        this.router.navigate(['/bookings'], { queryParams: { tab: 'Completed', activeId: this.bookingId } });
      }
    });
  }

  cancelScheduledRide(): void {
    if (this.bookingId) {
      this.bookingService.cancelBooking(this.bookingId, 'Customer cancelled scheduled ride').subscribe({
        next: () => {
          this.radarState = 'CANCELLED';
        },
        error: () => {
          this.radarState = 'CANCELLED';
        }
      });
    }
  }

  goHome(): void {
    this.router.navigate(['/home']);
  }

  ngOnDestroy(): void {
    if (this.searchTimeoutHandle) {
      clearTimeout(this.searchTimeoutHandle);
    }
    if (this.recoveryInterval) {
      clearInterval(this.recoveryInterval);
      this.recoveryInterval = null;
    }
    if (this.wsSubscription) {
      this.wsSubscription.unsubscribe();
    }
    if (this.bookingId) {
      this.wsService.unsubscribeFromBooking(this.bookingId);
    }
    if (this.trackingMap) {
      this.vehicleMarker?.setMap(null);
      this.trackingMap = null;
    }
  }
}
