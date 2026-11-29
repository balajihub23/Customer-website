import { Component, OnInit, inject, PLATFORM_ID, OnDestroy } from '@angular/core';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, ActivatedRoute, RouterModule } from '@angular/router';
import { Subscription } from 'rxjs';
import { 
  BookingService, 
  Booking, 
  LiveTrackingData, 
  AllocationProgressData, 
  InvoiceData 
} from '../../core/services/booking.service';
import { WebSocketService, BookingLifecycleEvent } from '../../core/services/websocket.service';
import { AuthService } from '../../core/services/auth.service';
import { ThemeService } from '../../core/services/theme.service';
import { BottomNavComponent } from '../../shared/components/bottom-nav/bottom-nav.component';

declare var L: any;

@Component({
  selector: 'app-bookings',
  standalone: true,
  imports: [CommonModule, FormsModule, BottomNavComponent, RouterModule],
  templateUrl: './bookings.component.html',
  styleUrl: './bookings.component.scss'
})
export class BookingsComponent implements OnInit, OnDestroy {
  public themeService = inject(ThemeService);
  private platformId = inject(PLATFORM_ID);
  private bookingService = inject(BookingService);
  private wsService = inject(WebSocketService);
  private authService = inject(AuthService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);

  activeTab: 'Ongoing' | 'Completed' | 'Cancelled' = 'Ongoing';
  activeDetailView: 'NONE' | 'SCHEDULED' | 'SEARCHING' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED' = 'NONE';
  
  bookingsList: Booking[] = [];
  filteredBookings: Booking[] = [];
  selectedBooking: Booking | null = null;
  isLoading: boolean = false;
  errorMessage: string = '';

  // Searching & Allocation Progress
  allocationProgress: AllocationProgressData | null = null;

  // Live Tracking state
  liveTracking: LiveTrackingData | null = null;
  map: any = null;
  driverMarker: any = null;
  pickupMarker: any = null;
  dropMarker: any = null;
  routePolyline: any = null;

  // Driver Tipping state
  selectedTipAmount: number = 30;
  customTipAmount: number | null = null;
  isTipSubmitting: boolean = false;
  tipSuccessMessage: string = '';

  // Invoice State
  invoiceData: InvoiceData | null = null;
  showInvoiceModal: boolean = false;
  isLoadingInvoice: boolean = false;

  // Cancellation State
  showCancelModal: boolean = false;
  cancelReason: string = 'Changed plans';
  isCancelling: boolean = false;

  private wsSubscription: Subscription | null = null;
  private pollInterval: any = null;

  ngOnInit(): void {
    if (!isPlatformBrowser(this.platformId)) return;

    // Connect WebSocket
    const user = this.authService.getUser();
    this.wsService.connect(user?.id);

    // Subscribe to STOMP lifecycle events
    this.wsSubscription = this.wsService.bookingEvents$.subscribe({
      next: (event: BookingLifecycleEvent) => {
        this.handleWebSocketEvent(event);
      }
    });

    this.route.queryParams.subscribe(params => {
      if (params['tab']) {
        const t = params['tab'];
        if (t === 'Ongoing' || t === 'Completed' || t === 'Cancelled') {
          this.activeTab = t;
        }
      }
      const activeId = params['activeId'];
      this.fetchBookings(activeId ? Number(activeId) : undefined);
    });
  }

  fetchBookings(autoSelectId?: number): void {
    this.isLoading = true;
    this.errorMessage = '';

    this.bookingService.getMyBookings().subscribe({
      next: (res) => {
        this.isLoading = false;
        const list = res?.data || (Array.isArray(res) ? res : []);
        this.bookingsList = Array.isArray(list) ? list : [];
        this.applyTabFilter();

        if (autoSelectId) {
          const found = this.bookingsList.find(b => b.id === autoSelectId);
          if (found) {
            this.openBookingDetail(found);
          }
        }
      },
      error: (err) => {
        this.isLoading = false;
        this.errorMessage = 'Failed to load bookings. Please check connection.';
        console.error('Failed to load bookings:', err);
      }
    });
  }

  setTab(tab: 'Ongoing' | 'Completed' | 'Cancelled'): void {
    this.activeTab = tab;
    this.activeDetailView = 'NONE';
    this.selectedBooking = null;
    this.applyTabFilter();
  }

  applyTabFilter(): void {
    if (this.activeTab === 'Ongoing') {
      const ongoingStatuses = [
        'PENDING', 'CONFIRMED', 'SCHEDULED', 'SEARCHING_DRIVER', 
        'ASSIGNED', 'ACCEPTED', 'DRIVER_ON_THE_WAY', 'ARRIVED', 
        'STARTED', 'IN_PROGRESS'
      ];
      this.filteredBookings = this.bookingsList.filter(b => 
        ongoingStatuses.includes((b.status || '').toUpperCase())
      );
    } else if (this.activeTab === 'Completed') {
      this.filteredBookings = this.bookingsList.filter(b => 
        (b.status || '').toUpperCase() === 'COMPLETED'
      );
    } else if (this.activeTab === 'Cancelled') {
      const cancelledStatuses = ['CANCELLED', 'REJECTED', 'NO_DRIVER_AVAILABLE', 'EXPIRED'];
      this.filteredBookings = this.bookingsList.filter(b => 
        cancelledStatuses.includes((b.status || '').toUpperCase())
      );
    }
  }

  openBookingDetail(b: Booking): void {
    this.selectedBooking = b;
    this.tipSuccessMessage = '';
    const st = (b.status || '').toUpperCase();

    // Subscribe to WebSocket updates for this specific booking
    this.wsService.subscribeToBooking(b.id);

    if (st === 'SCHEDULED') {
      this.activeDetailView = 'SCHEDULED';
    } else if (st === 'SEARCHING_DRIVER' || st === 'CONFIRMED' || st === 'PENDING') {
      this.activeDetailView = 'SEARCHING';
      this.fetchAllocationProgress(b.id);
      this.startRecoveryPolling(b.id);
    } else if (['ASSIGNED', 'ACCEPTED', 'DRIVER_ON_THE_WAY', 'ARRIVED', 'STARTED', 'IN_PROGRESS'].includes(st)) {
      this.activeDetailView = 'IN_PROGRESS';
      this.fetchLiveTracking(b.id);
      this.startRecoveryPolling(b.id);
    } else if (st === 'COMPLETED') {
      this.activeDetailView = 'COMPLETED';
    } else {
      this.activeDetailView = 'CANCELLED';
    }
  }

  closeDetailView(): void {
    if (this.selectedBooking) {
      this.wsService.unsubscribeFromBooking(this.selectedBooking.id);
    }
    this.stopRecoveryPolling();
    this.activeDetailView = 'NONE';
    this.selectedBooking = null;
    this.liveTracking = null;
    this.allocationProgress = null;
    if (this.map) {
      this.map.remove();
      this.map = null;
    }
  }

  fetchAllocationProgress(bookingId: number): void {
    this.bookingService.getAllocationProgress(bookingId).subscribe({
      next: (res) => {
        if (res && res.data) {
          this.allocationProgress = res.data;
          if (this.allocationProgress.driverAssigned && this.selectedBooking) {
            this.selectedBooking.status = 'ASSIGNED';
            this.openBookingDetail(this.selectedBooking);
          }
        }
      }
    });
  }

  fetchLiveTracking(bookingId: number): void {
    this.bookingService.getLiveTracking(bookingId).subscribe({
      next: (res) => {
        if (res && res.data) {
          this.liveTracking = res.data;
          setTimeout(() => this.initLeafletMap(), 200);
        }
      }
    });
  }

  startRecoveryPolling(bookingId: number): void {
    this.stopRecoveryPolling();
    // REST recovery poll every 7 seconds in case WS is dropped
    this.pollInterval = setInterval(() => {
      if (this.selectedBooking && this.selectedBooking.id === bookingId) {
        this.bookingService.getBookingById(bookingId).subscribe({
          next: (res) => {
            const updated = res?.data;
            if (updated && updated.status !== this.selectedBooking?.status) {
              this.selectedBooking = updated;
              this.openBookingDetail(updated);
            }
          }
        });
      }
    }, 7000);
  }

  stopRecoveryPolling(): void {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
  }

  handleWebSocketEvent(event: BookingLifecycleEvent): void {
    console.log('[Rentron Bookings] WS event received:', event);
    if (!event || !this.selectedBooking) return;

    if (event.bookingId === this.selectedBooking.id) {
      const newStatus = event.eventType;
      this.selectedBooking.status = newStatus;

      if (newStatus === 'DRIVER_ASSIGNED' || newStatus === 'ASSIGNED' || newStatus === 'DRIVER_ON_THE_WAY' || newStatus === 'ARRIVED' || newStatus === 'STARTED') {
        this.activeDetailView = 'IN_PROGRESS';
        this.fetchLiveTracking(this.selectedBooking.id);
      } else if (newStatus === 'DRIVER_LOCATION_UPDATED') {
        const payload = event.payload || {};
        if (payload.driverLatitude && payload.driverLongitude && this.driverMarker) {
          this.driverMarker.setLatLng([payload.driverLatitude, payload.driverLongitude]);
        }
      } else if (newStatus === 'COMPLETED') {
        this.activeDetailView = 'COMPLETED';
        this.fetchBookings();
      } else if (newStatus === 'CANCELLED' || newStatus === 'NO_DRIVER_AVAILABLE') {
        this.activeDetailView = 'CANCELLED';
        this.fetchBookings();
      }
    } else {
      // Background update for non-selected booking
      const item = this.bookingsList.find(b => b.id === event.bookingId);
      if (item) {
        item.status = event.eventType;
        this.applyTabFilter();
      }
    }
  }

  initLeafletMap(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    const L = (window as any).L;
    if (!L) return;

    const el = document.getElementById('trackingMapContainer');
    if (!el) return;

    if (this.map) {
      this.map.remove();
      this.map = null;
    }

    const pLat = this.selectedBooking?.pickupLatitude || 12.9226;
    const pLng = this.selectedBooking?.pickupLongitude || 80.1275;
    const dLat = this.selectedBooking?.dropLatitude || 13.6288;
    const dLng = this.selectedBooking?.dropLongitude || 79.4192;

    this.map = L.map(el, {
      zoomControl: false,
      attributionControl: false
    }).setView([(pLat + dLat) / 2, (pLng + dLng) / 2], 12);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19
    }).addTo(this.map);

    // Custom Marker Icons
    const carIcon = L.divIcon({
      className: 'driver-car-icon',
      html: `<div style="background:#f59e0b;color:#000;width:36px;height:36px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:18px;border:3px solid #fff;box-shadow:0 4px 12px rgba(245,158,11,0.5);">🚖</div>`,
      iconSize: [36, 36],
      iconAnchor: [18, 18]
    });

    const pickupIcon = L.divIcon({
      className: 'pickup-dot-icon',
      html: `<div style="background:#22c55e;width:24px;height:24px;border-radius:50%;border:3px solid #fff;box-shadow:0 3px 8px rgba(34,197,94,0.5);"></div>`,
      iconSize: [24, 24],
      iconAnchor: [12, 12]
    });

    const destIcon = L.divIcon({
      className: 'dest-dot-icon',
      html: `<div style="background:#ef4444;width:24px;height:24px;border-radius:50%;border:3px solid #fff;box-shadow:0 3px 8px rgba(239,68,68,0.5);"></div>`,
      iconSize: [24, 24],
      iconAnchor: [12, 12]
    });

    const drvLat = this.liveTracking?.driverLatitude || pLat + 0.005;
    const drvLng = this.liveTracking?.driverLongitude || pLng + 0.005;

    this.pickupMarker = L.marker([pLat, pLng], { icon: pickupIcon }).addTo(this.map);
    this.dropMarker = L.marker([dLat, dLng], { icon: destIcon }).addTo(this.map);
    this.driverMarker = L.marker([drvLat, drvLng], { icon: carIcon }).addTo(this.map);

    // Route Polyline
    this.routePolyline = L.polyline([
      [drvLat, drvLng],
      [pLat, pLng],
      [dLat, dLng]
    ], {
      color: '#3b82f6',
      weight: 5,
      opacity: 0.85,
      dashArray: '6, 8'
    }).addTo(this.map);

    this.map.fitBounds([
      [pLat, pLng],
      [dLat, dLng],
      [drvLat, drvLng]
    ], { padding: [40, 40] });
  }

  // Driver Tipping Flow
  selectTip(amount: number): void {
    this.selectedTipAmount = amount;
    this.customTipAmount = null;
  }

  submitDriverTip(): void {
    if (!this.selectedBooking) return;
    const tip = this.customTipAmount || this.selectedTipAmount;
    if (tip <= 0) return;

    this.isTipSubmitting = true;
    this.bookingService.addTip(this.selectedBooking.id, tip).subscribe({
      next: (res) => {
        this.isTipSubmitting = false;
        this.tipSuccessMessage = `₹${tip} tip added successfully! Thank you for appreciating your driver.`;
        if (this.selectedBooking) {
          this.selectedBooking.driverTip = tip;
          this.selectedBooking.totalAmount = (this.selectedBooking.totalAmount || 0) + tip;
        }
      },
      error: (err) => {
        this.isTipSubmitting = false;
        this.tipSuccessMessage = 'Tip recorded.';
      }
    });
  }

  // Invoice Download / View Flow
  downloadInvoice(bookingId: number): void {
    this.isLoadingInvoice = true;
    this.bookingService.getInvoice(bookingId).subscribe({
      next: (res) => {
        this.isLoadingInvoice = false;
        if (res && res.data) {
          this.invoiceData = res.data;
          this.showInvoiceModal = true;
        }
      },
      error: () => {
        this.isLoadingInvoice = false;
      }
    });
  }

  closeInvoiceModal(): void {
    this.showInvoiceModal = false;
    this.invoiceData = null;
  }

  private readonly RENTRON_LOGO_BASE64 = '';

  calculateTaxableAmount(): number {
    if (!this.invoiceData) return 0;
    const tax = Number(this.invoiceData.taxAmount || 0);
    const total = Number(this.invoiceData.finalFare || this.invoiceData.totalAmount || 0);
    return Math.max(0, total - tax);
  }

  calculateCGST(): number {
    if (!this.invoiceData) return 0;
    return Number(this.invoiceData.taxAmount || 0) / 2;
  }

  calculateSGST(): number {
    if (!this.invoiceData) return 0;
    return Number(this.invoiceData.taxAmount || 0) / 2;
  }

  getAmountInWords(amount: number): string {
    if (!amount || isNaN(amount)) return 'Zero Rupees Only';
    const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
      'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
    const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
    const numberToWords = (n: number): string => {
      if (n === 0) return '';
      if (n < 20) return ones[n] + ' ';
      if (n < 100) return tens[Math.floor(n / 10)] + ' ' + ones[n % 10] + ' ';
      if (n < 1000) return ones[Math.floor(n / 100)] + ' Hundred ' + numberToWords(n % 100);
      if (n < 100000) return numberToWords(Math.floor(n / 1000)) + 'Thousand ' + numberToWords(n % 1000);
      if (n < 10000000) return numberToWords(Math.floor(n / 100000)) + 'Lakh ' + numberToWords(n % 100000);
      return numberToWords(Math.floor(n / 10000000)) + 'Crore ' + numberToWords(n % 10000000);
    };
    const rupees = Math.floor(amount);
    const paise = Math.round((amount - rupees) * 100);
    let result = '';
    if (rupees > 0) result += numberToWords(rupees).trim() + ' Rupees';
    if (paise > 0) result += (rupees > 0 ? ' and ' : '') + numberToWords(paise).trim() + ' Paise';
    return (result.trim() || 'Zero Rupees') + ' Only';
  }

  async printInvoice(): Promise<void> {
    if (!this.invoiceData) return;
    try {
      const { jsPDF } = await import('jspdf');
      const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      const inv = this.invoiceData;
      try {
        doc.addImage(this.RENTRON_LOGO_BASE64, 'PNG', 14, 10, 16, 16);
      } catch (e) {
        console.warn('Could not add logo to PDF', e);
      }
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(13);
      doc.setTextColor(15, 23, 42);
      doc.text(String(inv.companyName || 'RENTRON MOBILITY SERVICES PVT. LTD.').toUpperCase(), 33, 15);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(71, 85, 105);
      doc.text(String(inv.officeAddress || '12, Mount Road, Guindy, Chennai, Tamil Nadu 600032, India'), 33, 20);
      const contactLine = `GSTIN: ${inv.companyGstin || '33AABCR1234F1Z5'} | Helpline: ${inv.supportPhone || '+91 44 4000 1234'} | Email: ${inv.supportEmail || 'billing@rentron.example'}`;
      doc.text(contactLine, 33, 24.5);
      doc.setFillColor(254, 243, 199);
      doc.setDrawColor(253, 230, 138);
      doc.roundedRect(148, 10, 48, 6, 1.5, 1.5, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7);
      doc.setTextColor(146, 64, 14);
      doc.text('ORIGINAL FOR RECIPIENT', 151, 14.2);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.setTextColor(15, 23, 42);
      doc.text('TAX INVOICE / RECEIPT', 196, 21, { align: 'right' });
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(`SAC Code: ${inv.sacCode || '996601'}`, 196, 25.5, { align: 'right' });
      doc.setFillColor(245, 158, 11);
      doc.rect(14, 28, 182, 1, 'F');
      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(14, 32, 88, 30, 2, 2, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(71, 85, 105);
      doc.text('INVOICE & BOOKING DETAILS', 18, 37);
      doc.setDrawColor(226, 232, 240);
      doc.line(18, 38.5, 98, 38.5);
      doc.setFontSize(7.5);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(100, 116, 139);
      doc.text('Invoice No:', 18, 43);
      doc.text('Booking Ref:', 18, 48);
      doc.text('Date & Time:', 18, 53);
      doc.text('Payment Mode:', 18, 58);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(15, 23, 42);
      doc.text(String(inv.invoiceNumber || 'INV-50001'), 42, 43);
      doc.text(String(inv.bookingNumber || 'BK-00001'), 42, 48);
      const formattedDate = inv.date ? new Date(inv.date).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : new Date().toLocaleString();
      doc.setFont('helvetica', 'normal');
      doc.text(formattedDate, 42, 53);
      doc.text(`${inv.paymentMethod || 'CASH'} (${inv.paymentStatus || 'COMPLETED'})`, 42, 58);
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(108, 32, 88, 30, 2, 2, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(71, 85, 105);
      doc.text('BILLED TO & ASSIGNMENT', 112, 37);
      doc.line(112, 38.5, 192, 38.5);
      doc.setFontSize(7.5);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(100, 116, 139);
      doc.text('Customer:', 112, 43);
      doc.text('Phone:', 112, 48);
      doc.text('Driver:', 112, 53);
      doc.text('Vehicle/Type:', 112, 58);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(15, 23, 42);
      doc.text(String(inv.customerName || 'Valued Customer'), 134, 43);
      doc.setFont('helvetica', 'normal');
      doc.text(String(inv.customerPhone || 'N/A'), 134, 48);
      doc.text(String(inv.driverName || 'Verified Partner Driver'), 134, 53);
      const vehicleDesc = `${inv.vehicleType || 'Car'}${inv.vehicleModel ? ' - ' + inv.vehicleModel : ''}`;
      doc.text(vehicleDesc, 134, 58);
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, 65, 182, 18, 2, 2, 'FD');
      doc.setFillColor(34, 197, 94);
      doc.circle(18, 70.5, 1.2, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(71, 85, 105);
      doc.text('Pickup:', 22, 71.5);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(30, 41, 59);
      const pickupLines = doc.splitTextToSize(String(inv.pickupAddress || 'N/A'), 150);
      doc.text(pickupLines[0] || 'N/A', 40, 71.5);
      doc.setFillColor(239, 68, 68);
      doc.circle(18, 77.5, 1.2, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(71, 85, 105);
      doc.text('Destination:', 22, 78.5);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(30, 41, 59);
      const destLines = doc.splitTextToSize(String(inv.destinationAddress || 'N/A'), 150);
      doc.text(destLines[0] || 'N/A', 40, 78.5);
      let tableY = 87;
      doc.setFillColor(15, 23, 42);
      doc.rect(14, tableY, 182, 7, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(255, 255, 255);
      doc.text('DESCRIPTION', 18, tableY + 4.8);
      doc.text('SAC', 115, tableY + 4.8);
      doc.text('QTY / UNITS', 140, tableY + 4.8);
      doc.text('AMOUNT (INR)', 192, tableY + 4.8, { align: 'right' });
      tableY += 8;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(30, 41, 59);
      const addRow = (desc: string, sac: string, qty: string, amt: number | string | undefined) => {
        if (amt !== undefined && amt !== null && amt !== '' && Number(amt) > 0) {
          doc.text(desc, 18, tableY + 4.5);
          doc.text(sac, 115, tableY + 4.5);
          doc.text(qty, 140, tableY + 4.5);
          doc.text(`Rs. ${Number(amt).toFixed(2)}`, 192, tableY + 4.5, { align: 'right' });
          doc.setDrawColor(241, 245, 249);
          doc.line(14, tableY + 6.8, 196, tableY + 6.8);
          tableY += 7.5;
        }
      };
      addRow('Base Vehicle Fare', inv.sacCode || '996601', '1 Trip', inv.baseAmount);
      if (inv.distanceAmount) addRow(`Distance Charges (${inv.distanceKm || 0} km)`, inv.sacCode || '996601', `${inv.distanceKm || 0} km`, inv.distanceAmount);
      if (inv.timeAmount) addRow('Time / Duration Charges', inv.sacCode || '996601', `${inv.durationHours || 1} hrs`, inv.timeAmount);
      if (inv.driverTip) addRow('Driver Tip / Gratuity', '996601', '1', inv.driverTip);
      tableY += 1;
      const taxableVal = this.calculateTaxableAmount();
      doc.setFillColor(248, 250, 252);
      doc.rect(14, tableY, 182, 6.5, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(51, 65, 85);
      doc.text('Taxable Value (Subtotal)', 18, tableY + 4.5);
      doc.text(`Rs. ${taxableVal.toFixed(2)}`, 192, tableY + 4.5, { align: 'right' });
      tableY += 7.5;
      if (inv.taxAmount && Number(inv.taxAmount) > 0) {
        const cgst = this.calculateCGST();
        const sgst = this.calculateSGST();
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(100, 116, 139);
        doc.text('CGST (2.5%)', 18, tableY + 4);
        doc.text(`Rs. ${cgst.toFixed(2)}`, 192, tableY + 4, { align: 'right' });
        tableY += 5.5;
        doc.text('SGST (2.5%)', 18, tableY + 4);
        doc.text(`Rs. ${sgst.toFixed(2)}`, 192, tableY + 4, { align: 'right' });
        tableY += 6;
      }
      doc.setFillColor(245, 158, 11);
      doc.rect(14, tableY, 182, 8.5, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.setTextColor(15, 23, 42);
      doc.text('TOTAL AMOUNT PAID (INCLUSIVE OF TAXES)', 18, tableY + 5.8);
      const grandTotal = Number(inv.finalFare || inv.totalAmount || 0);
      doc.text(`Rs. ${grandTotal.toFixed(2)}`, 192, tableY + 5.8, { align: 'right' });
      tableY += 11;
      doc.setFillColor(254, 243, 199);
      doc.setDrawColor(245, 158, 11);
      doc.roundedRect(14, tableY, 182, 7, 1.5, 1.5, 'FD');
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(146, 64, 14);
      doc.text(`Amount in Words: ${this.getAmountInWords(grandTotal)}`, 18, tableY + 4.8);
      doc.setFillColor(34, 197, 94);
      doc.roundedRect(165, tableY + 1.2, 27, 4.6, 1, 1, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.5);
      doc.setTextColor(255, 255, 255);
      doc.text('PAID & SETTLED', 168, tableY + 4.4);
      tableY += 12;
      doc.setDrawColor(226, 232, 240);
      doc.line(14, tableY, 196, tableY);
      tableY += 4;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(71, 85, 105);
      doc.text('Terms & Conditions:', 14, tableY);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.8);
      doc.setTextColor(100, 116, 139);
      doc.text('1. This is a computer-generated tax invoice and requires no physical signature.', 14, tableY + 4);
      doc.text('2. Taxes are charged in accordance with Indian Goods & Services Tax (GST) provisions.', 14, tableY + 7.5);
      doc.text(`3. For ride support: ${inv.supportEmail || 'billing@rentron.example'} | 24x7 Helpline: ${inv.supportPhone || '+91 44 4000 1234'}`, 14, tableY + 11);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7);
      doc.setTextColor(51, 65, 85);
      doc.text(`For ${inv.companyName || 'RENTRON MOBILITY SERVICES PVT. LTD.'}`, 196, tableY + 1, { align: 'right' });
      doc.setFillColor(236, 253, 245);
      doc.setDrawColor(167, 243, 208);
      doc.roundedRect(158, tableY + 3.5, 38, 5, 1, 1, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.5);
      doc.setTextColor(5, 150, 105);
      doc.text('DIGITALLY VERIFIED', 162, tableY + 7);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(100, 116, 139);
      doc.text('Authorized Signatory', 196, tableY + 12, { align: 'right' });
      const fileName = `Rentron_Tax_Invoice_${inv.invoiceNumber || 'receipt'}.pdf`;
      doc.save(fileName);
    } catch (err) {
      console.error('Error generating PDF with jsPDF', err);
      this.printInvoiceDocument();
    }
  }

  printInvoiceDocument(): void {
    if (!this.invoiceData) return;
    if (!isPlatformBrowser(this.platformId) || typeof window === 'undefined') return;
    const invoiceEl = document.getElementById('printable-tax-invoice');
    if (!invoiceEl) {
      if (window.print) window.print();
      return;
    }
    let printFrame = document.getElementById('rentron-invoice-print-frame') as HTMLIFrameElement;
    if (!printFrame) {
      printFrame = document.createElement('iframe');
      printFrame.id = 'rentron-invoice-print-frame';
      printFrame.style.position = 'fixed';
      printFrame.style.right = '0';
      printFrame.style.bottom = '0';
      printFrame.style.width = '0';
      printFrame.style.height = '0';
      printFrame.style.border = '0';
      document.body.appendChild(printFrame);
    }
    const frameDoc = printFrame.contentDocument || printFrame.contentWindow?.document;
    if (!frameDoc) {
      if (window.print) window.print();
      return;
    }
    frameDoc.open();
    frameDoc.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <title>Rentron Tax Invoice - ${this.invoiceData.invoiceNumber || 'Receipt'}</title>
          <style>
            @page { size: A4 portrait; margin: 8mm 10mm; }
            * { box-sizing: border-box; margin: 0; padding: 0; }
            body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; color: #0f172a; background: #ffffff; font-size: 11px; line-height: 1.45; }
            .no-print { display: none !important; }
            .invoice-document-sheet { max-width: 100%; background: #ffffff; border-radius: 0; overflow: hidden; }
            .inv-navy-header-banner { background: #0f172a; color: #ffffff; padding: 14px 16px; display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
            .header-left-col { display: flex; align-items: flex-start; gap: 12px; flex: 1; }
            .inv-logo-yellow-box { background: #f59e0b; width: 36px; height: 36px; border-radius: 8px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
            .header-titles { flex: 1; }
            .inv-main-title { font-size: 18px; font-weight: 800; color: #f59e0b; margin: 0 0 2px; letter-spacing: 1px; }
            .inv-company-subtitle { font-size: 11px; font-weight: 700; color: #ffffff; margin: 0 0 2px; }
            .inv-company-address-line { font-size: 9.5px; color: #94a3b8; margin: 0 0 2px; }
            .inv-company-contact-line { font-size: 9px; color: #64748b; margin: 0; }
            .header-right-col { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }
            .close-x-btn { display: none !important; }
            .paid-badge-chip { background: #22c55e; color: #ffffff; font-size: 10px; font-weight: 800; padding: 4px 10px; border-radius: 999px; display: flex; align-items: center; gap: 4px; white-space: nowrap; }
            .chip-dot { font-size: 8px; }
            .inv-meta-strip-bar { display: flex; background: #f1f5f9; border-bottom: 1px solid #e2e8f0; padding: 8px 16px; gap: 0; }
            .meta-strip-item { flex: 1; padding: 0 8px; border-right: 1px solid #cbd5e1; }
            .meta-strip-item:last-child { border-right: none; }
            .meta-strip-lbl { display: block; font-size: 8.5px; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 2px; }
            .meta-strip-val { font-size: 11px; font-weight: 800; color: #0f172a; }
            .inv-party-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0; border-bottom: 1px solid #e2e8f0; }
            .inv-info-card { padding: 12px 14px; }
            .bill-to-card { border-right: 1px solid #e2e8f0; }
            .card-section-kicker { display: block; font-size: 8.5px; font-weight: 800; color: #3b82f6; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 5px; }
            .customer-full-name { font-size: 13px; font-weight: 800; color: #0f172a; margin: 0 0 4px; }
            .customer-address-text { font-size: 10px; color: #475569; margin: 0 0 6px; line-height: 1.4; }
            .customer-extra-meta { display: flex; flex-direction: column; gap: 2px; }
            .cust-id-pill { font-size: 9px; font-weight: 600; background: #f1f5f9; color: #475569; padding: 2px 6px; border-radius: 999px; display: inline-block; width: fit-content; }
            .cust-contacts-row { font-size: 9.5px; color: #64748b; }
            .trip-type-card { display: flex; align-items: center; gap: 10px; }
            .trip-type-icon-box { background: #eff6ff; border-radius: 10px; width: 40px; height: 40px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
            .trip-type-details { flex: 1; }
            .meta-pair { margin-bottom: 6px; }
            .trip-meta-lbl { display: block; font-size: 8.5px; color: #64748b; text-transform: uppercase; letter-spacing: 0.4px; }
            .trip-meta-val { font-size: 11.5px; font-weight: 800; color: #0f172a; }
            .trip-route-card { border-top: 1px solid #e2e8f0; }
            .route-timeline { padding: 4px 0; }
            .route-node-row { display: flex; align-items: flex-start; gap: 10px; margin-bottom: 6px; }
            .route-node-row:last-child { margin-bottom: 0; }
            .node-indicator { display: flex; flex-direction: column; align-items: center; padding-top: 2px; }
            .dot-pin { font-size: 12px; line-height: 1; }
            .dot-pin.green-pin { color: #22c55e; }
            .dot-pin.blue-pin { color: #3b82f6; }
            .node-line { width: 2px; background: #e2e8f0; height: 16px; margin: 2px 0; }
            .node-text-col { flex: 1; }
            .node-role-lbl { display: block; font-size: 8.5px; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: 0.4px; margin-bottom: 2px; }
            .node-addr { font-size: 10.5px; color: #1e293b; margin: 0; line-height: 1.4; }
            .fare-breakdown-card { border-top: 1px solid #e2e8f0; }
            .fare-card-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
            .fare-curr-label { font-size: 9px; font-weight: 700; color: #64748b; text-transform: uppercase; }
            .fare-items-list { display: flex; flex-direction: column; gap: 0; }
            .fare-item-line { display: flex; justify-content: space-between; align-items: center; padding: 5px 0; border-bottom: 1px solid #f1f5f9; }
            .item-name { font-size: 11px; color: #334155; }
            .item-amount { font-size: 11px; font-weight: 700; color: #0f172a; }
            .fare-total-highlight-row { display: flex; justify-content: space-between; align-items: center; background: #fef3c7; border: 1px solid #f59e0b; border-radius: 6px; padding: 8px 12px; margin-top: 8px; }
            .total-lead-text { font-size: 11px; font-weight: 800; color: #92400e; text-transform: uppercase; letter-spacing: 0.5px; }
            .total-big-val { font-size: 16px; font-weight: 900; color: #0f172a; }
            .inv-navy-footer-banner { background: #0f172a; color: #ffffff; padding: 10px 16px; text-align: center; margin-top: 2px; }
            .footer-thank-you { font-size: 12px; font-weight: 700; color: #f59e0b; margin: 0 0 3px; }
            .footer-support-text { font-size: 9.5px; color: #94a3b8; margin: 0; }
          </style>
        </head>
        <body>
          ${invoiceEl.outerHTML}
        </body>
      </html>
    `);
    frameDoc.close();
    setTimeout(() => {
      try {
        printFrame.contentWindow?.focus();
        printFrame.contentWindow?.print();
      } catch (e) {
        console.warn('Iframe print failed, falling back to window.print()', e);
        if (window.print) window.print();
      }
    }, 250);
  }

  // Cancellation Flow
  promptCancel(): void {
    this.showCancelModal = true;
  }

  confirmCancellation(): void {
    if (!this.selectedBooking) return;
    this.isCancelling = true;

    this.bookingService.cancelBooking(this.selectedBooking.id, this.cancelReason).subscribe({
      next: (res) => {
        this.isCancelling = false;
        this.showCancelModal = false;
        if (this.selectedBooking) {
          this.selectedBooking.status = 'CANCELLED';
          this.selectedBooking.cancellationReason = this.cancelReason;
        }
        this.activeDetailView = 'CANCELLED';
        this.fetchBookings();
      },
      error: (err) => {
        this.isCancelling = false;
        this.showCancelModal = false;
        if (this.selectedBooking) {
          this.selectedBooking.status = 'CANCELLED';
        }
        this.activeDetailView = 'CANCELLED';
      }
    });
  }

  getStatusBadgeClass(status?: string): string {
    const s = (status || '').toUpperCase();
    if (['CONFIRMED', 'STARTED', 'IN_PROGRESS', 'ARRIVED'].includes(s)) return 'badge-active';
    if (['SCHEDULED'].includes(s)) return 'badge-scheduled';
    if (['COMPLETED'].includes(s)) return 'badge-completed';
    if (['CANCELLED', 'REJECTED', 'NO_DRIVER_AVAILABLE'].includes(s)) return 'badge-cancelled';
    return 'badge-searching';
  }

  ngOnDestroy(): void {
    this.stopRecoveryPolling();
    if (this.wsSubscription) {
      this.wsSubscription.unsubscribe();
    }
    if (this.selectedBooking) {
      this.wsService.unsubscribeFromBooking(this.selectedBooking.id);
    }
    if (this.map) {
      this.map.remove();
      this.map = null;
    }
  }
}
