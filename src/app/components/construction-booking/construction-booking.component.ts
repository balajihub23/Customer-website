import { Component, ViewChild, ElementRef, OnInit, inject, PLATFORM_ID, ChangeDetectorRef } from '@angular/core';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, ActivatedRoute } from '@angular/router';
import { BookingService, MachineryItem } from '../../core/services/booking.service';
import { GoogleMapService } from '../../core/services/google-map.service';

export type ConstructionStep =
  | 'WORK_LOCATION'
  | 'CONFIRM_WORK_SITE'
  | 'WORK_DETAILS'
  | 'SELECT_MACHINERY'
  | 'SELECT_VARIANT'
  | 'DURATION_PRICING'
  | 'OPERATOR_SEARCH'
  | 'OPERATOR_MATCHED'
  | 'JOB_DETAILS';

export interface EquipmentVariant {
  imageUrl?:string;
  vehicleModelId?:number;
  vehicleSubModelId?:number;
  id: string;
  name: string;
  subtitle: string;
  badge: string;
  specText: string;
  hourlyRate: number;
}

export interface DurationOption {
  id: string;
  label: string;
  tag?: string;
  description: string;
  hours: number;
  priceMultiplier?: number;
  fixedPrice?: number;
}

@Component({
  selector: 'app-construction-booking',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './construction-booking.component.html',
  styleUrl: './construction-booking.component.scss'
})
export class ConstructionBookingComponent implements OnInit {
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private bookingService = inject(BookingService);
  private googleMapService = inject(GoogleMapService);
  private platformId = inject(PLATFORM_ID);
  private cdr = inject(ChangeDetectorRef);

  step: ConstructionStep = 'WORK_LOCATION';

  // Step 1 & 2: Work Location & Confirm Work Site
  workAddress = '';
  siteSelected = false;
  workTitle: string = 'Work location';
  workLat: number = 12.9249;
  workLng: number = 80.1275;
  searchQuery: string = '';
  completeAddress: string = '';
  nearbyLandmark: string = '';
  siteContactNumber: string = '';
  isDetectingGps: boolean = false;
  searchingWorkAddress: boolean = false;
  workPlaceSuggestions: any[] = [];

  async onWorkLocationSearch(): Promise<void> {
    const revision = ++this.revision;
    this.siteSelected = false;
    this.workPlaceSuggestions = [];
    const q = this.workAddress.trim();
    this.searchingWorkAddress = q.length >= 2;
    if (!this.searchingWorkAddress) return;
    try {
      const places = await this.googleMapService.getPlaces(q);
      if (revision === this.revision) this.workPlaceSuggestions = places || [];
    } catch {
      if (revision === this.revision) this.workPlaceSuggestions = [];
    } finally {
      if (revision === this.revision) this.searchingWorkAddress = false;
    }
  }

  async selectWorkPlace(place:any):Promise<void> {
    const revision = ++this.revision;
    this.workPlaceSuggestions = [];
    this.searchingWorkAddress = true;
    this.siteSelected = false;
    try {
      const point = place.lat != null && place.lng != null ? place :
        await this.googleMapService.geoCode(place.address || place.title);
      if (revision !== this.revision || !Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return;
      this.workLat = point.lat;
      this.workLng = point.lng;
      this.workTitle = place.title || 'Work site';
      this.workAddress = place.address || this.workTitle;
      this.workMarker?.setPosition(point);
      this.workSiteMap?.panTo(point);
      this.siteSelected = true;
    } catch {
      if (revision === this.revision) this.siteSelected = false;
    } finally {
      if (revision === this.revision) this.searchingWorkAddress = false;
    }
  }

  get validSiteContact() {
    return !this.siteContactNumber.trim() || /^\+?\d{7,15}$/.test(this.siteContactNumber.replace(/[\s()-]/g,''));
  }

  // Step 3: Work Details
  workTypes = ['Excavation', 'Demolition', 'Earthmoving', 'Lifting & Crane', 'Road Rolling', 'Material Transport', 'Grading'];
  selectedWorkType: string = 'Excavation';
  scheduleLater = false;
  selectedDateIso = '';
  hour = 9;
  minute = 0;
  period = 'AM';
  hours = Array.from({length:12},(_,i)=>i+1);
  minutes = Array.from({length:60},(_,i)=>i);
  localDay(date:Date) {
    return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,10);
  }
  get today() { return this.localDay(new Date()); }
  get preferredStartTime() {
    return String(this.hour%12+(this.period==='PM'?12:0)).padStart(2,'0')+':'+String(this.minute).padStart(2,'0');
  }
  get validStart() {
    return !this.scheduleLater || Date.parse(this.selectedDateIso+'T'+this.preferredStartTime)>Date.now();
  }

  // Step 4: Select Machinery
  machinerySearch: string = '';
  machineryList: MachineryItem[] = [];
  selectedMachinery: MachineryItem | null = null;
  loadingMachines = true;

  // Step 5: Select Variant
  variants: EquipmentVariant[] = [];
  selectedVariant!: EquipmentVariant;
  nearby: any[] = [];
  get availableDrivers() {
    return this.bookingService.available(this.nearby, this.selectedMachinery?.productId!, this.selectedVariant);
  }

  // Step 6: Duration & Pricing
  durationOptions: DurationOption[] = [
    { id: '1h', label: '1 Hour', tag: 'Quick Work', description: 'Emergency quick trench or minor site clearing', hours: 1 },
    { id: '4h', label: '4 Hours', tag: 'Half Shift', description: 'Optimal for single foundation excavation', hours: 4 },
    { id: '8h', label: '8 Hours', tag: 'Standard Shift', description: 'Eight hours from your start time', hours: 8 },
    { id: '24h', label: '1 Day (24 Hrs Site Hold)', description: 'Equipment on site for 24 hours', hours: 24 },
    { id: 'custom', label: 'Custom Duration', description: 'Hourly flex billing tailored for exact jobs', hours: 10 }
  ];
  selectedDurationId: string = '8h';
  customHours: number = 10;
  transportRatePerKm: number = 80;
  advancePaymentPercentage: number = 30;
  paymentMode: 'Cash' | 'Online' = 'Cash';
  isSubmitting: boolean = false;
  errorMessage: string = '';

  // Step 7 & 8: Operator Search & Matched
  searchState: 'SEARCHING' | 'NO_OPERATORS' = 'SEARCHING';
  searchRadiusKm: number = 15;
  createdBookingId: number | null = null;
  searchPollTimer: any = null;
  matchedOperator: {
    name: string;
    initials: string;
    phone: string;
    experience: string;
    completedJobs: number;
    vehicleNumber: string;
    machineName: string;
    fuelType: string;
    power: string;
  } | null = null;

  ngOnInit(): void {
    const next = new Date(Date.now()+3600000);
    this.selectedDateIso = this.localDay(next);
    this.hour = next.getHours()%12 || 12;
    this.minute = next.getMinutes();
    this.period = next.getHours()>=12?'PM':'AM';
    if (isPlatformBrowser(this.platformId)) {
      const savedAddr = localStorage.getItem('rentron_current_address') || localStorage.getItem('FullAddress');
      const savedTitle = localStorage.getItem('rentron_current_title') || localStorage.getItem('title');
      const savedLat = localStorage.getItem('rentron_current_lat') || localStorage.getItem('latitude');
      const savedLng = localStorage.getItem('rentron_current_lng') || localStorage.getItem('longitude');
      if (savedAddr) this.workAddress = savedAddr;
      if (savedTitle) this.workTitle = savedTitle;
      if (savedLat) this.workLat = parseFloat(savedLat);
      if (savedLng) this.workLng = parseFloat(savedLng);
      this.siteSelected = !!(savedAddr && savedLat && savedLng && Number.isFinite(this.workLat) && Number.isFinite(this.workLng));

      const userStr = localStorage.getItem('customer_user_info');
      if (userStr) {
        try {
          const u = JSON.parse(userStr);
          if (u.phone) this.siteContactNumber = u.phone;
        } catch { }
      }
    }

    this.bookingService.getBookingSettings().subscribe({
      next: (res: any) => {
        const s = res?.data;
        if (s?.advancePaymentPercentage !== undefined && s?.advancePaymentPercentage !== null) {
          this.advancePaymentPercentage = Number(s.advancePaymentPercentage);
        }
        if (s?.transportRatePerKm !== undefined && s?.transportRatePerKm !== null) {
          this.transportRatePerKm = Number(s.transportRatePerKm);
        }
        this.cdr.detectChanges();
      },
      error: () => {}
    });

    this.bookingService.getMachineryCatalog().subscribe({
      next: res => {
        this.loadingMachines = false;
        this.machineryList = (res.data || []).map(m=>({...m,image:this.bookingService.imageSource(m.image)}));
        const target = this.route.snapshot.queryParamMap.get('machineryId');
        if (target) this.machineryList = [...this.machineryList].sort((a,b)=>Number(b.id===target)-Number(a.id===target));
        this.cdr.detectChanges();
      },
      error: () => { this.loadingMachines = false; this.errorMessage = 'Equipment catalog unavailable. Please reload.'; }
    });
  }

  get filteredMachinery(): any[] {
    const list = this.machineryList;
    const q = (this.machinerySearch || '').trim().toLowerCase();
    if (!q) return list;
    return list.filter((m: any) => (m.name || '').toLowerCase().includes(q));
  }

  private workMarker: any;
  private workSiteMap: any;
  private revision = 0;

  @ViewChild('workMap')
  set workMap(ref: ElementRef<HTMLElement> | undefined) {
    if (!ref || !isPlatformBrowser(this.platformId)) return;
    const el = ref.nativeElement;
    this.googleMapService.loadGoogleMaps().then(maps => {
      if (!el.isConnected) return;
      const position = { lat: this.workLat, lng: this.workLng };
      this.workSiteMap = new maps.Map(el, { center: position, zoom: 16, disableDefaultUI: true, gestureHandling: 'greedy' });
      this.workMarker = new maps.Marker({ position, map: this.workSiteMap, draggable: true });
      const move = (e: any) => this.moveWorkSite(e.latLng.lat(), e.latLng.lng());
      this.workMarker.addListener('dragend', move);
      this.workSiteMap.addListener('click', move);
    }).catch(() => el.textContent = 'Google Maps unavailable');
  }

  async searchWorkAddress(): Promise<void> {
    const query = this.workAddress;
    const [place] = await this.googleMapService.getPlaces(query);
    if (query !== this.workAddress) return;
    if (!place) {
      this.workAddress = 'Select a point on the map';
      return;
    }
    const point = place.lat && place.lng ? { lat: place.lat, lng: place.lng }
      : await this.googleMapService.geoCode(place.address);
    await this.moveWorkSite(point.lat, point.lng);
  }

  private async moveWorkSite(lat: number, lng: number): Promise<void> {
    const revision = ++this.revision;
    this.siteSelected = true;
    this.searchingWorkAddress = false;
    this.workPlaceSuggestions = [];
    this.workLat = lat;
    this.workLng = lng;
    this.workMarker?.setPosition({ lat, lng });
    this.workSiteMap?.panTo({ lat, lng });
    this.workAddress = lat.toFixed(6) + ', ' + lng.toFixed(6);
    const place = await this.googleMapService.getPlaceDetails(lat, lng).catch(()=>null);
    if (!place) return;
    if (revision !== this.revision) return;
    this.workAddress = place.address || this.workAddress;
    this.workTitle = place.title || 'Work location';
    this.cdr.detectChanges();
  }

  detectCurrentLocation(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    this.isDetectingGps = true;
    this.googleMapService.getCurrentPositionRobust().then(async (pos) => {
      await this.moveWorkSite(pos.latitude, pos.longitude);
      this.isDetectingGps = false;
      this.cdr.detectChanges();
    }).catch(() => {
      this.isDetectingGps = false;
      this.cdr.detectChanges();
    });
  }

  goBack(): void {
    switch (this.step) {
      case 'WORK_LOCATION': this.router.navigate(['/home']); break;
      case 'CONFIRM_WORK_SITE': this.step = 'WORK_LOCATION'; break;
      case 'WORK_DETAILS': this.step = 'CONFIRM_WORK_SITE'; break;
      case 'SELECT_MACHINERY': this.step = 'WORK_DETAILS'; break;
      case 'SELECT_VARIANT': this.step = 'SELECT_MACHINERY'; break;
      case 'DURATION_PRICING': this.step = 'SELECT_VARIANT'; break;
      case 'OPERATOR_SEARCH':
        this.stopSearchPolling();
        this.step = 'DURATION_PRICING';
        break;
      case 'OPERATOR_MATCHED':
        this.step = 'SELECT_MACHINERY';
        break;
    }
  }

  stopSearchPolling(): void {
    if (this.searchPollTimer) {
      clearInterval(this.searchPollTimer);
      this.searchPollTimer = null;
    }
  }

  get formattedScheduleDate(): string {
    if (!this.selectedDateIso) return 'Today';
    const d = new Date(this.selectedDateIso);
    return isNaN(d.getTime()) ? this.selectedDateIso : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  startOperatorSearch(): void {
    if (this.createdBookingId) this.router.navigate(['/track'], {queryParams:{bookingId:this.createdBookingId}});
  }

  retryOperatorSearch() { this.startOperatorSearch(); }

  tryOtherVehicle(): void {
    this.stopSearchPolling();
    this.step = 'SELECT_MACHINERY';
  }

  callOperator(): void {
    if (this.matchedOperator?.phone) {
      window.location.href = `tel:${this.matchedOperator.phone}`;
    }
  }

  openOperatorChat(): void {
    this.router.navigate(['/bookings'], { queryParams: this.createdBookingId ? { activeId: this.createdBookingId } : {} });
  }

  getAdvanceAmount(): number {
    return Math.round(this.getEquipmentRentalTotal() * (this.advancePaymentPercentage / 100));
  }

  getRemainingAmount(): number {
    return this.getEquipmentRentalTotal() - this.getAdvanceAmount();
  }

  openJobDetails(): void {
    this.step = 'JOB_DETAILS';
  }

  confirmAdvanceAndBooking(): void {
    this.router.navigate(['/bookings'], { queryParams: this.createdBookingId ? { activeId: this.createdBookingId } : {} });
  }

  contactFleetSupport(): void {
    this.router.navigate(['/profile']);
  }

  selectMachineryCard(m: any): void {
    this.selectedMachinery = m;
    this.nearby = [];
    this.errorMessage = '';
    this.bookingService.vehicleCatalog().subscribe({error:()=>this.errorMessage='Unable to load variants. Tap the machine to retry.', next:({data}) => {
      if (this.selectedMachinery !== m) return;
      const options = this.bookingService.variants(data || [],m.productId);
      this.variants = (options.length ? options : [m]).map(v => ({
        ...v, subtitle:v.description || m.name, badge:m.hourlyRate ? '₹'+m.hourlyRate+'/hr' : '',
        specText:'', hourlyRate:m.hourlyRate
      }));
      this.selectedVariant = this.variants[0];
      this.step = 'SELECT_VARIANT';
      this.bookingService.searchNearbyDrivers(this.workLat,this.workLng).subscribe(res => {
        if (this.selectedMachinery === m) this.nearby = res.data || [];
      });
    }});
  }

  getSelectedHours(): number {
    if (this.selectedDurationId === 'custom') return this.customHours || 1;
    const opt = this.durationOptions.find(o => o.id === this.selectedDurationId);
    return opt ? opt.hours : 8;
  }

  estimates: Record<number,number> = {};
  quoteRevision = 0;
  showPricing() {
    this.step = 'DURATION_PRICING';
    this.errorMessage = '';
    this.estimates = {};
    this.quoteRevision++;
    for (const hrs of new Set(this.durationOptions.map(o=>o.id==='custom'?this.customHours:o.hours))) this.quoteHours(hrs);
  }

  quoteHours(hrs:number) {
    const revision = this.quoteRevision;
    this.bookingService.getAuthoritativeQuote({
      productId:this.selectedMachinery!.productId!, bookingType:'HEAVY_EQUIPMENT',
      pickupLatitude:this.workLat,pickupLongitude:this.workLng,durationHours:hrs
    }).subscribe({
      next:res=>{ if (revision===this.quoteRevision) this.estimates[hrs]=res.data?.totalEstimatedFare || 0; },
      error:()=>{ if (revision===this.quoteRevision) this.estimates[hrs]=0; }
    });
  }

  getOptionPrice(opt:DurationOption) {
    return this.estimates[opt.id==='custom'?this.customHours:opt.hours];
  }

  getEquipmentRentalTotal() { return this.estimates[this.getSelectedHours()] || 0; }

  adjustCustomHours(delta: number): void {
    this.customHours = Math.max(1, (this.customHours || 1) + delta);
    this.selectedDurationId = 'custom';
    if (!this.estimates[this.customHours]) this.quoteHours(this.customHours);
  }

  submitConstructionBooking(): void {
    this.errorMessage = '';
    if (this.isSubmitting || !this.getEquipmentRentalTotal()) return;
    const scheduledPickupAt = this.scheduleLater ? this.selectedDateIso + 'T' + this.preferredStartTime : undefined;
    if (!this.validStart) {
      this.errorMessage = 'Choose a future work start time.';
      return;
    }
    const productId = this.selectedMachinery?.productId || this.machineryList.find(m => m.id === this.selectedMachinery?.id)?.productId;
    if (!productId) {
      this.errorMessage = 'Select an available machine from the catalog.';
      return;
    }
    this.isSubmitting = true;
    const payload: any = {
      bookingType: 'HEAVY_EQUIPMENT',
      productId,
      vehicleModelId:this.selectedVariant.vehicleModelId,
      vehicleSubModelId:this.selectedVariant.vehicleSubModelId,
      productName: this.selectedMachinery?.name || this.selectedVariant?.name || 'JCB Backhoe',
      pickupAddress: `${this.completeAddress ? this.completeAddress + ', ' : ''}${this.workAddress}`,
      pickupLatitude: this.workLat,
      pickupLongitude: this.workLng,
      destinationAddress: this.workAddress,
      landmark: this.nearbyLandmark,
      contactPhone: this.siteContactNumber,
      workType: this.selectedWorkType,
      scheduledPickupAt,
      durationHours: this.getSelectedHours(),
      paymentMethod: this.paymentMode.toUpperCase(),
      estimatedFare: this.getEquipmentRentalTotal()
    };

    this.bookingService.createBooking(payload).subscribe({
      next: (res: any) => {
        this.isSubmitting = false;
        this.createdBookingId = res?.data?.id || res?.id || null;
        this.startOperatorSearch();
      },
      error: (err: any) => {
        this.isSubmitting = false;
        this.errorMessage = err?.error?.message || 'Unable to create construction booking. Please try again.';
        this.cdr.detectChanges();
      }
    });
  }
}
