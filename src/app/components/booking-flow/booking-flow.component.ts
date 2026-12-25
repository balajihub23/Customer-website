import { forkJoin } from 'rxjs';
import { Subscription, auditTime } from 'rxjs';
import { Component, OnInit, inject, PLATFORM_ID, OnDestroy, AfterViewInit, ChangeDetectorRef } from '@angular/core';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, ActivatedRoute } from '@angular/router';
import { 
  BookingService, 
  Product, 
  RentalPackage, 
  QuotationRequest, 
  QuotationResponse, 
  Booking, 
  MachineryItem 
} from '../../core/services/booking.service';
import { WebSocketService } from '../../core/services/websocket.service';
import { ThemeService } from '../../core/services/theme.service';
import { GoogleMapService, AutoCompletePlace } from '../../core/services/google-map.service';

declare var google: any;

export interface DynamicVehicleCard {
  id: number | string;
  vehicleModelId?: number;
  vehicleSubModelId?: number;
  productId: number;
  code: string;
  name: string;
  category: 'Hatchback' | 'Sedan' | 'SUV' | 'Auto' | 'Bike' | 'Equipment' | string;
  tag: string;
  seats: number | string;
  fare: number;
  eta: string;
  icon: string;
  imageUrl?: string;
  fleet: string[];
  baseFareForPackage: number;
  extraKmRate: number;
  extraMinRate: number;
  nearbyDriversCount?: number;
  description: string;
}

export interface SuggestionLocation {
  name: string;
  details: string;
  lat: number;
  lng: number;
  isRecent?: boolean;
}

@Component({
  selector: 'app-booking-flow',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './booking-flow.component.html',
  styleUrl: './booking-flow.component.scss'
})
export class BookingFlowComponent implements OnInit, AfterViewInit, OnDestroy {
  private bookingService = inject(BookingService);
  private wsService = inject(WebSocketService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private platformId = inject(PLATFORM_ID);
  public themeService = inject(ThemeService);
  private googleMapService = inject(GoogleMapService);
  private cdr = inject(ChangeDetectorRef);

  // Dynamic Google Maps API Key from booking_settings (No hardcoded sample places)
  googleApiKey = this.googleMapService.defaultKey;
  razorpayKey = '';
  googlePlacesSuggestions: AutoCompletePlace[] = [];
  private driverStatusSub: Subscription | null = null;
  private driverSyncTimer: any = null;
  isSearchingPlaces: boolean = false;
  nearbyActiveDrivers: any[] = [];
  isFetchingNearbyDrivers: boolean = false;
  bookingSettings: any = null;
  initialRideId: string = '';

  // Step 1: Location Access & Contact Modal State (Screenshot 1)
  showLocationPermissionModal: boolean = false;
  showContactPickerModal: boolean = false;
  rideRecipient: 'MYSELF' | 'OTHER' = 'MYSELF';
  recipientContactName: string = '';
  recipientContactPhone: string = '';

  // Step 2: Stop Added State (Screenshot 2)
  hasStop: boolean = false;
  stopAddress: string = '';
  showEditStopModal: boolean = false;
  stopLat: number = 0;
  stopLng: number = 0;
  stopSearchQuery: string = '';
  stopPlaceSuggestions: AutoCompletePlace[] = [];
  isSearchingStopPlaces: boolean = false;

  // Active Category: 'DAILY_RIDES' | 'RENTALS' | 'OUTSTATION' | 'EQUIPMENT'
  activeCategory: 'DAILY_RIDES' | 'RENTALS' | 'OUTSTATION' | string = 'DAILY_RIDES';

  // Pickup Location
  pickupLocation: string = 'Current Location';
  pickupLat: number = 12.9226;
  pickupLng: number = 80.1275;

  // Destination Location & Search
  destinationLocation: string = '';
  destLat: number = 12.9200;
  destLng: number = 80.1250;
  destinationSearchQuery: string = '';
  isSelectingDestination: boolean = false;
  hasConfirmedDestination: boolean = false;
  currentStep: 'SEARCH_DESTINATION' | 'CONFIRM_LOCATION_MAP' | 'SELECT_VEHICLE' = 'SEARCH_DESTINATION';

  // Popular / Recent Destinations matching Figma Prototype
  allSuggestions: SuggestionLocation[] = [];
  filteredSuggestions: SuggestionLocation[] = [];

  // Outstation Mode: 'ONE_WAY' | 'ROUND_TRIP'
  outstationMode: 'ONE_WAY' | 'ROUND_TRIP' = 'ONE_WAY';

  // Dynamic Products & Vehicles
  allProducts: Product[] = [];
  vehiclesList: DynamicVehicleCard[] = [];
  selectedVehicle: DynamicVehicleCard | null = null;
  activeVehicleInfoModal: DynamicVehicleCard | null = null;
  isLoadingProducts: boolean = false;
  isCalculatingFare: boolean = false;

  // Dynamic Rental Packages
  rentalPackages: RentalPackage[] = [];
  selectedRentalPackage: RentalPackage | null = null;
  isLoadingPackages: boolean = false;
  showRentalRulesModal: boolean = false;
  currentRentalStep: 'SELECT_PACKAGE_AND_CAR' | 'CONFIRM_PICKUP' = 'SELECT_PACKAGE_AND_CAR';
  popularOutstationDestinations = [
    { name: 'Tirupati', state: 'Andhra Pradesh', address: 'Tirupati, Andhra Pradesh, India', lat: 13.6288, lng: 79.4192 },
    { name: 'Kerala', state: 'India', address: 'Kerala, India', lat: 9.9312, lng: 76.2673 },
    { name: 'Pondicherry', state: 'Tamil Nadu', address: 'Puducherry, Tamil Nadu, India', lat: 11.9416, lng: 79.8083 }
  ];
  showConfirmPickupSheet: boolean = false;

  // Scheduled Wheel Picker State
  showScheduleModal: boolean = false;
  scheduleRoundTripTab: 'LEAVE_ON' | 'RETURN_BY' = 'LEAVE_ON';
  
  wheelDays: { label: string; date: Date }[] = [];
  wheelHours: string[] = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'];
  wheelMinutes: string[] = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));
  wheelPeriods: string[] = ['AM', 'PM'];

  selectedLeaveDayIndex: number = 0;
  selectedLeaveHour: string = '07';
  selectedLeaveMinute: string = '15';
  selectedLeavePeriod: string = 'PM';

  selectedReturnDayIndex: number = 1;
  selectedReturnHour: string = '9';
  selectedReturnMinute: string = '00';
  selectedReturnPeriod: string = 'PM';

  scheduleDisplayString: string = '';
  roundTripDisplayString: string = '';
  scheduledPickupIso: string = '';
  scheduledReturnIso: string = '';

  // Payment Mode
  paymentMode: 'Cash' | 'Online' = 'Cash';
  tempPaymentMode: 'Cash' | 'Online' = 'Cash';
  showPaymentModeModal: boolean = false;

  // Review Booking Sheet
  showReviewBookingSheet: boolean = false;
  currentQuotation: QuotationResponse | null = null;
  estimatedFareDetails = {
    baseFare: 0,
    distanceAmount: 0,
    timeAmount: 0,
    extraKmCharge: 0,
    nightAllowance: 0,
    driverAllowance: 0,
    taxes: 0,
    convenienceFee: 18,
    totalFare: 0
  };

  // Booking Submission State
  isBookingSubmitting: boolean = false;
  showRideScheduledSuccessModal: boolean = false;
  confirmedBookingReference: Booking | null = null;
  errorMessage: string = '';

  // Heavy Machinery Flow
  machineryCatalog: MachineryItem[] = [];
  selectedMachinery: MachineryItem | null = null;
  operatorRequired: boolean = true;
  machineryDurationHours: number = 8;

  ngOnInit(): void {
    this.buildWheelDays();
    this.initScheduleStrings();

    this.route.queryParams.subscribe(params => {
      if (params['category']) {
        const c = params['category'].toUpperCase();
        if (c === 'RENTAL' || c === 'RENTALS') this.activeCategory = 'RENTALS';
        else if (c === 'OUTSTATION') this.activeCategory = 'OUTSTATION';
        else if (c === 'EQUIPMENT') this.activeCategory = 'EQUIPMENT';
        else this.activeCategory = 'DAILY_RIDES';
      }
      if (params['rideId'] || params['ride'] || params['product']) {
        this.initialRideId = String(params['rideId'] || params['ride'] || params['product']).toLowerCase();
      }
      if (params['pickup']) {
        this.pickupLocation = params['pickup'];
      }
      if (params['destination']) {
        this.destinationLocation = params['destination'];
        this.destinationSearchQuery = params['destination'];
        this.hasConfirmedDestination = true;
      }
    });

    this.loadCatalogAndRentalPackages();

    if (isPlatformBrowser(this.platformId)) {
      const savedLat = localStorage.getItem('rentron_current_lat') || localStorage.getItem('latitude');
      const savedLng = localStorage.getItem('rentron_current_lng') || localStorage.getItem('longitude');
      const savedAddr = localStorage.getItem('rentron_current_address') || localStorage.getItem('FullAddress') || localStorage.getItem('title');
      if (savedLat && savedLng) {
        this.pickupLat = parseFloat(savedLat);
        this.pickupLng = parseFloat(savedLng);
      }
      if (savedAddr && (!this.pickupLocation || this.pickupLocation === 'Current Location')) {
        this.pickupLocation = savedAddr;
      }
    }

    this.detectCurrentLocation();

    this.checkInitialLocationPermission();
    this.loadBookingSettingsAndMapKey();
    this.wsService.connect();
    this.wsService.subscribeToDriverStatus();
    this.driverStatusSub = this.wsService.driverStatus$.pipe(auditTime(1500)).subscribe(() => {
      this.loadNearbyDrivers();
    });
    if (isPlatformBrowser(this.platformId)) {
      this.driverSyncTimer = setInterval(() => {
        this.loadNearbyDrivers();
      }, 6000);
    }
  }

  ngAfterViewInit(): void {
    if (isPlatformBrowser(this.platformId)) {
      setTimeout(() => this.initMap(), 250);
    }
  }

  ngOnDestroy(): void {
    this.nearbyFetch?.unsubscribe();
    this.driverStatusSub?.unsubscribe();
    if (this.driverSyncTimer) clearInterval(this.driverSyncTimer);
    this.directionsRenderer?.setMap(null);
    this.googleCabMarkers.forEach(marker => marker.setMap(null));
  }

  // ==========================================
  // GOOGLE MAPS INTERACTIVE INTEGRATION
  // ==========================================
  private googleMap: any = null;
  private googlePickupMarker: any = null;
  private googleDestMarker: any = null;
  private googleCabMarkers: any[] = [];
  private directionsService: any = null;
  private directionsRenderer: any = null;


  initMap(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    const el = document.getElementById('rentalPickupMap') || document.getElementById('bookingFlowMap');
    if (!el) return;

    if (typeof google !== 'undefined' && google.maps) {
      this.initGoogleMap();
    } else {
      this.googleMapService.loadGoogleMaps(this.googleApiKey)
        .then(() => this.initGoogleMap())
        .catch(() => this.mapUnavailable());
    }
  }

  initGoogleMap(): void {
    const el = document.getElementById('rentalPickupMap') || document.getElementById('bookingFlowMap');
    if (!el || typeof google === 'undefined' || !google.maps) return;

    const isDark = this.themeService.isDarkMode();
    const darkStyles = [
      { elementType: 'geometry', stylers: [{ color: '#242f3e' }] },
      { elementType: 'labels.text.stroke', stylers: [{ color: '#242f3e' }] },
      { elementType: 'labels.text.fill', stylers: [{ color: '#746855' }] },
      { featureType: 'administrative.locality', elementType: 'labels.text.fill', stylers: [{ color: '#d59563' }] },
      { featureType: 'poi', elementType: 'labels.text.fill', stylers: [{ color: '#d59563' }] },
      { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#263c3f' }] },
      { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#38414e' }] },
      { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#212a37' }] },
      { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#9ca5b3' }] },
      { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#746855' }] },
      { featureType: 'transit', elementType: 'geometry', stylers: [{ color: '#2f3948' }] },
      { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#17263c' }] },
      { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#515c6d' }] }
    ];

    try {
      this.directionsRenderer?.setMap(null);
      this.directionsRenderer = null;
      this.googleMap = new google.maps.Map(el, {
        gestureHandling: 'greedy',
        center: { lat: this.pickupLat, lng: this.pickupLng },
        zoom: this.currentStep === 'SELECT_VEHICLE' ? 14 : 15,
        disableDefaultUI: true,
        zoomControl: false,
        mapTypeControl: false,
        streetViewControl: false,
        fullscreenControl: false,
        styles: isDark ? darkStyles : []
      });

      this.plotGooglePickupMarker();
      this.googleMap.addListener('click', (event: any) => {
        if (!event.latLng) return;
        const pickup = this.activeCategory === 'RENTALS' || this.activeCategory === 'EQUIPMENT';
        if (pickup) {
          this.googlePickupMarker.setPosition(event.latLng);
          this.movePin(true, event.latLng);
        } else if (!this.hasConfirmedDestination && this.currentStep === 'SEARCH_DESTINATION') {
          const lat = event.latLng.lat(), lng = event.latLng.lng();
          this.googleMapService.getPlaceDetails(lat, lng, this.googleApiKey).then(place => this.selectGooglePlace(place));
        } else if (this.currentStep === 'CONFIRM_LOCATION_MAP') {
          this.googleDestMarker?.setPosition(event.latLng);
          this.movePin(false, event.latLng);
        }
      });
      if (this.nearbyActiveDrivers && this.nearbyActiveDrivers.length > 0) {
        this.plotGoogleNearbyCabs(this.nearbyActiveDrivers);
      } else {
        this.loadNearbyDrivers();
      }

      if (this.hasConfirmedDestination && this.activeCategory !== 'RENTALS') {
        this.plotGoogleDestMarker();
        this.drawGoogleRoute();
      } else if (this.currentStep === 'CONFIRM_LOCATION_MAP') {
        this.plotGoogleDestMarker();
      }
    } catch (e) {
      console.warn('Google Map init failed:', e);
      this.mapUnavailable();
    }
  }

  plotGooglePickupMarker(): void {
    if (!this.googleMap || typeof google === 'undefined' || !google.maps) return;
    if (this.googlePickupMarker) {
      this.googlePickupMarker.setMap(null);
    }
    this.googlePickupMarker = new google.maps.Marker({
      position: { lat: this.pickupLat, lng: this.pickupLng },
      map: this.googleMap,
      draggable: true,
      title: 'Pickup: ' + this.pickupLocation,
      icon: {
        path: google.maps.SymbolPath.CIRCLE,
        scale: 8,
        fillColor: '#10B981',
        fillOpacity: 1,
        strokeColor: '#FFFFFF',
        strokeWeight: 3
      }
    });
    this.googlePickupMarker.addListener('dragend', (e: any) => this.movePin(true, e.latLng));
  }

  plotGoogleDestMarker(): void {
    if (!this.googleMap || typeof google === 'undefined' || !google.maps) return;
    if (this.googleDestMarker) {
      this.googleDestMarker.setMap(null);
    }
    this.googleDestMarker = new google.maps.Marker({
      position: { lat: this.destLat, lng: this.destLng },
      map: this.googleMap,
      draggable: true,
      title: 'Destination: ' + this.destinationLocation,
      icon: {
        path: google.maps.SymbolPath.CIRCLE,
        scale: 9,
        fillColor: '#EF4444',
        fillOpacity: 1,
        strokeColor: '#FFFFFF',
        strokeWeight: 3
      }
    });
    this.googleDestMarker.addListener('dragend', (e: any) => this.movePin(false, e.latLng));
    this.googleMap.panTo({ lat: this.destLat, lng: this.destLng });
  }

  
  // ==========================================
  // REAL NEARBY DRIVERS INTEGRATION
  // ==========================================
  catalog: any[] = [];
  private nearbyRequest = 0;
  private nearbyFetch?: Subscription;
  private nearbyKey = '';
  private nearbyStarted = 0;
  get availableDrivers() {
    const v = this.selectedVehicle;
    return v ? this.bookingService.available(this.nearbyActiveDrivers, v.productId, v) : [];
  }
  loadNearbyDrivers(lat?: number, lng?: number): void {
    const qLat = lat !== undefined ? lat : this.pickupLat;
    const qLng = lng !== undefined ? lng : this.pickupLng;
    if (!qLat || !qLng) return;

    const radius = this.bookingSettings?.initialRadiusKm || this.bookingSettings?.maxRadiusKm;
    if (document.hidden) return;
    const key = [qLat, qLng, radius].join('/');
    if (key === this.nearbyKey && (this.isFetchingNearbyDrivers || Date.now() - this.nearbyStarted < 3000)) return;
    this.nearbyKey = key;
    this.nearbyStarted = Date.now();
    this.nearbyFetch?.unsubscribe();
    const request = ++this.nearbyRequest;
    this.isFetchingNearbyDrivers = true;
    this.nearbyFetch = this.bookingService.searchNearbyDrivers(qLat, qLng, radius).subscribe({
      next: (res) => {
        if (request !== this.nearbyRequest) return;
        this.isFetchingNearbyDrivers = false;
        this.nearbyActiveDrivers = res?.data || [];
        this.applyNearbyDriversToVehicles(this.nearbyActiveDrivers);
        this.plotGoogleNearbyCabs();
      },
      error: () => {
        if (request !== this.nearbyRequest) return;
        this.isFetchingNearbyDrivers = false;
        this.nearbyActiveDrivers = [];
        this.applyNearbyDriversToVehicles([]);
        this.plotGoogleNearbyCabs();
      }
    });
  }

  applyNearbyDriversToVehicles(drivers: any[]): void {
    if (!drivers || !this.vehiclesList) return;

    this.vehiclesList.forEach(v => {
      const matching = this.bookingService.available(drivers, v.productId, v);
      v.nearbyDriversCount = matching.length;

      if (matching.length > 0) {
        const minDistance = Math.min(...matching.map(m => m.distanceKm !== undefined ? m.distanceKm : 1.0));
        const mins = Math.max(1, Math.round(minDistance * 2.5));
        const now = new Date();
        now.setMinutes(now.getMinutes() + mins + 15);
        const dropTime = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        v.eta = `${mins} min • Drop by ${dropTime}`;
      } else {
        v.eta = 'No drivers nearby';
      }
    });

    // Synchronize selected vehicle
    if (this.selectedVehicle) {
      const match = this.vehiclesList.find(v => v.id === this.selectedVehicle?.id || v.code === this.selectedVehicle?.code);
      if (match) {
        this.selectedVehicle.nearbyDriversCount = match.nearbyDriversCount;
        this.selectedVehicle.eta = match.eta;
      }
    }
  }

  plotGoogleNearbyCabs(driversList?: any[]): void {
    if (!this.googleMap || typeof google === 'undefined' || !google.maps) return;
    this.googleCabMarkers.forEach(m => m.setMap(null));
    this.googleCabMarkers = [];

    const drivers = this.availableDrivers;
    if (!drivers || !Array.isArray(drivers) || drivers.length === 0) {
      // If no active drivers available in location, do NOT show any markers
      return;
    }

    drivers.forEach(driver => {
      const lat = Number(driver.latitude);
      const lng = Number(driver.longitude);
      if (isNaN(lat) || isNaN(lng) || (lat === 0 && lng === 0)) return;

      const vehicleType = driver.selectedVehicleType || driver.category || 'Car';
      const modelName = driver.selectedMachineryModel || driver.vehicleName || '';
      const emoji = this.getVehicleEmoji(vehicleType, modelName);
      const markerIcon = this.getVehicleMarkerIcon(emoji, vehicleType);

      const marker = new google.maps.Marker({
        position: { lat, lng },
        map: this.googleMap,
        title: `${driver.fullName || 'Driver'} • ${vehicleType}`,
        icon: markerIcon,
        zIndex: 10
      });

      const infoContent = `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 13px; padding: 4px 6px; line-height: 1.4; min-width: 140px;">
          <div style="font-weight: 700; color: #111827; display: flex; align-items: center; gap: 6px; font-size: 14px;">
            <span>${emoji}</span> <span>${driver.fullName || 'Driver'}</span>
          </div>
          <div style="color: #4b5563; font-size: 12px; margin-top: 2px;">
            ${vehicleType} ${modelName ? '• ' + modelName : ''}
          </div>
          <div style="color: #059669; font-size: 11px; font-weight: 600; margin-top: 3px; display: flex; align-items: center; gap: 4px;">
            <span style="display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: #10B981;"></span>
            Available Nearby ${driver.distanceKm !== undefined ? '(' + driver.distanceKm + ' km)' : ''}
          </div>
        </div>
      `;

      const infoWindow = new google.maps.InfoWindow({ content: infoContent });
      marker.addListener('click', () => {
        infoWindow.open(this.googleMap, marker);
      });

      this.googleCabMarkers.push(marker);
    });
  }

  getVehicleEmoji(vehicleType?: string, model?: string): string {
    const v = (vehicleType || '').toLowerCase();
    const m = (model || '').toLowerCase();
    // Prioritize selectedVehicleType first
    if (v.includes('car')) return '🚗';
    if (v.includes('bike') || v.includes('motorcycle')) return '🛵';
    if (v.includes('scooter')) return '🛵';
    if (v.includes('auto') || v.includes('rickshaw')) return '🛺';
    if (v.includes('jcb') || v.includes('machinery') || v.includes('crane') || v.includes('truck') || v.includes('equipment')) return '🚜';
    // Fallback to checking model string
    if (m.includes('bike') || m.includes('scooter') || m.includes('activa')) return '🛵';
    if (m.includes('auto')) return '🛺';
    if (m.includes('jcb') || m.includes('excavator') || m.includes('crane') || m.includes('truck')) return '🚜';
    return '🚗'; // Default is Car
  }

  getVehicleMarkerIcon(emoji: string, vehicleType: string): any {
    const isDark = this.themeService.isDarkMode();
    const bgFill = isDark ? '#1F2937' : '#FFFFFF';
    const borderStroke = '#F59E0B'; // Amber accent
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="46" height="46" viewBox="0 0 46 46">
        <defs>
          <filter id="cabShadow" x="-25%" y="-25%" width="150%" height="150%">
            <feDropShadow dx="0" dy="2.5" stdDeviation="3" flood-color="#000000" flood-opacity="0.35"/>
          </filter>
        </defs>
        <circle cx="23" cy="23" r="19" fill="${bgFill}" stroke="${borderStroke}" stroke-width="2.5" filter="url(#cabShadow)"/>
        <text x="23" y="30" font-size="21" text-anchor="middle" font-family="'Segoe UI Emoji', 'Apple Color Emoji', 'Noto Color Emoji', sans-serif">${emoji}</text>
      </svg>
    `;
    return {
      url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg),
      scaledSize: new google.maps.Size(46, 46),
      anchor: new google.maps.Point(23, 23)
    };
  }

  private selectInitialOrPreferredVehicle(available: DynamicVehicleCard[]): void {
    if (!available || available.length === 0) return;
    let selected: DynamicVehicleCard | undefined;
    if (this.initialRideId) {
      selected = available.find(v => 
        (v.code && v.code.toLowerCase().includes(this.initialRideId)) ||
        (v.name && v.name.toLowerCase().includes(this.initialRideId)) ||
        (v.category && v.category.toLowerCase().includes(this.initialRideId))
      );
    }
    if (!selected) {
      // Default to Mini as requested
      selected = available.find(v => v.code === 'PROD_MINI' || (v.name && v.name.toLowerCase().includes('mini'))) || available[0];
    }
    this.selectedVehicle = selected;
    this.plotGoogleNearbyCabs();
  }

  private routeVersion = 0;
  drawGoogleRoute(): void {
    if (!this.googleMap || typeof google === 'undefined' || !google.maps) return;
    if (!this.directionsService) {
      this.directionsService = new google.maps.DirectionsService();
    }
    if (!this.directionsRenderer) {
      this.directionsRenderer = new google.maps.DirectionsRenderer({
        map: this.googleMap,
        suppressMarkers: true,
        polylineOptions: {
          strokeColor: '#EAB308',
          strokeWeight: 5,
          strokeOpacity: 0.95
        }
      });
    }

    const waypoints: any[] = [];
    if (this.hasStop && this.stopLat && this.stopLng) {
      waypoints.push({
        location: { lat: this.stopLat, lng: this.stopLng },
        stopover: true
      });
    }

    const renderer = this.directionsRenderer;
    const request = ++this.routeVersion;
    this.directionsService.route({
      origin: { lat: this.pickupLat, lng: this.pickupLng },
      destination: { lat: this.destLat, lng: this.destLng },
      waypoints: waypoints,
      travelMode: google.maps.TravelMode.DRIVING
    }, (res: any, status: string) => {
      if (status === 'OK' && res && request === this.routeVersion) {
        renderer.setDirections(res);
      }
    });
  }



  mapUnavailable(): void {
    this.errorMessage = 'Google Maps could not load. Please retry.';
  }

  private async movePin(pickup: boolean, point: any): Promise<void> {
    const lat = point.lat(), lng = point.lng();
    const label = lat.toFixed(6) + ', ' + lng.toFixed(6);
    if (pickup) {
      this.pickupLat = lat;
      this.pickupLng = lng;
      this.pickupLocation = label;
      this.loadNearbyDrivers(lat, lng);
    } else {
      this.destLat = lat;
      this.destLng = lng;
      this.destinationLocation = label;
    }
    if (this.hasConfirmedDestination) this.drawGoogleRoute();
    this.recalculateAuthoritativeQuote();
    const place = await this.googleMapService.getPlaceDetails(lat, lng, this.googleApiKey);
    if (pickup && lat === this.pickupLat && lng === this.pickupLng) this.pickupLocation = place.address || label;
    if (!pickup && lat === this.destLat && lng === this.destLng) {
      this.destinationLocation = this.destinationSearchQuery = place.address || label;
    }
    this.cdr.detectChanges();
  }

  drawRouteOnMap(): void {
    if (this.googleMap) {
      this.drawGoogleRoute();
    }
  }

  plotPickupMarker(): void {
    if (this.googleMap) {
      this.plotGooglePickupMarker();
    }
  }

  updateMapTiles(): void {
    if (this.googleMap) {
      this.initGoogleMap();
    }
  }

  recenterMap(): void {
    if (this.googleMap && typeof google !== 'undefined' && google.maps) {
      this.googleMap.panTo({ lat: this.pickupLat, lng: this.pickupLng });
      this.googleMap.setZoom(16);
    }
  }

  // ==========================================
  // DESTINATION SEARCH & SUGGESTIONS
  // ==========================================
  
  detectCurrentLocation(): void {
    if (isPlatformBrowser(this.platformId)) {
      this.googleMapService.getCurrentPositionRobust().then(async (pos) => {
        this.pickupLat = pos.latitude;
        this.pickupLng = pos.longitude;
        try {
          const place = await this.googleMapService.getPlaceDetails(this.pickupLat, this.pickupLng, this.googleApiKey);
          if (place && place.address) {
            this.pickupLocation = place.address;
          }
        } catch {
          this.pickupLocation = 'Current Location';
        }
        if (this.googleMap) {
          this.googleMap.panTo({ lat: this.pickupLat, lng: this.pickupLng });
          this.plotGooglePickupMarker();
        }
        if (this.hasConfirmedDestination) {
          this.drawGoogleRoute();
          this.recalculateAuthoritativeQuote();
        }
        this.cdr.detectChanges();
      }).catch((err) => {
        console.warn('GPS detection failed in booking flow:', err);
      });
    }
  }

loadBookingSettingsAndMapKey(): void {
    this.bookingService.getBookingSettings().subscribe({
      next: (res) => {
        if (res && res.data) {
          this.bookingSettings = res.data;
          if (res.data.mapKey) {
            this.googleApiKey = res.data.mapKey;
            if (isPlatformBrowser(this.platformId)) {
              this.googleMapService.loadGoogleMaps(this.googleApiKey);
            }
          }
          if (res.data.keyId) {
            this.razorpayKey = res.data.keyId;
          }
        }
      },
      error: () => {
        if (isPlatformBrowser(this.platformId)) {
          this.googleMapService.loadGoogleMaps(this.googleApiKey);
        }
      }
    });

  }

  // Real-time Google Maps Places Autocomplete search (No hardcoded sample data)
  private destinationRequest = 0;
  private pickupRequest = 0;

  onDestinationSearchChange(): void {
    const request = ++this.destinationRequest;
    const q = (this.destinationSearchQuery || '').trim();
    this.isSelectingDestination = true;
    if (!q || q.length < 1) {
      this.googlePlacesSuggestions = [];
      this.isSearchingPlaces = false;
      return;
    }

    this.isSearchingPlaces = true;
    this.googleMapService.getPlaces(q, this.googleApiKey).then(places => {
      if (request !== this.destinationRequest || q !== this.destinationSearchQuery.trim()) return;
      this.isSearchingPlaces = false;
      this.googlePlacesSuggestions = places || [];
    }).catch(() => {
      if (request !== this.destinationRequest) return;
      this.isSearchingPlaces = false;
    });
  }

  async selectGooglePlace(place: AutoCompletePlace): Promise<void> {
    this.destinationRequest++;
    this.isSearchingPlaces = false;
    this.destinationLocation = place.address || place.title;
    this.destinationSearchQuery = place.title;
    this.isSelectingDestination = false;
    this.googlePlacesSuggestions = [];

    if (this.activeCategory === 'OUTSTATION') {
      this.hasConfirmedDestination = true;
    } else {
      this.hasConfirmedDestination = false;
      this.currentStep = 'CONFIRM_LOCATION_MAP';
    }

    if (place.lat && place.lng) {
      this.destLat = place.lat;
      this.destLng = place.lng;
    } else {
      try {
        const coords = await this.googleMapService.geoCode(place.address, this.googleApiKey);
        if (coords) {
          this.destLat = coords.lat;
          this.destLng = coords.lng;
        }
      } catch (e) {
        this.errorMessage = 'Could not locate this destination. Tap the map to select it.';
        this.hasConfirmedDestination = false;
        this.currentStep = 'SEARCH_DESTINATION';
        setTimeout(() => this.initMap());
        return;
      }
    }

    if (this.activeCategory === 'OUTSTATION') {
      this.currentStep = 'SELECT_VEHICLE';
      this.recalculateAuthoritativeQuote();
    }
    setTimeout(() => {
      this.initMap();
      if (this.googleMap) {
        this.plotGoogleDestMarker();
      }
    }, 150);
  }

  editDestination(): void {
    this.hasConfirmedDestination = false;
    this.isSelectingDestination = true;
  }

  selectCurrentLocationAsDestination(): void {
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition((pos) => {
        this.googleMapService.getAddress(pos.coords.latitude, pos.coords.longitude, this.googleApiKey).then(addr => {
          this.selectGooglePlace({
            title: 'Current Location',
            address: addr,
            lat: pos.coords.latitude,
            lng: pos.coords.longitude
          });
        });
      });
    }
  }

  onDestinationSearchChangeOld(): void {
    const q = (this.destinationSearchQuery || '').toLowerCase().trim();
    if (!q) {
      this.filteredSuggestions = [...this.allSuggestions];
    } else {
      this.filteredSuggestions = this.allSuggestions.filter(s => 
        s.name.toLowerCase().includes(q) || s.details.toLowerCase().includes(q)
      );
    }
    this.isSelectingDestination = true;
  }

  selectSuggestion(item: SuggestionLocation): void {
    this.destinationLocation = item.name + ', ' + item.details;
    this.destinationSearchQuery = item.name;
    this.destLat = item.lat;
    this.destLng = item.lng;
    this.isSelectingDestination = false;
    this.hasConfirmedDestination = false;
    this.currentStep = 'CONFIRM_LOCATION_MAP';

    setTimeout(() => {
      this.initMap();
      if (this.googleMap) {
        this.plotGoogleDestMarker();
      }
    }, 150);
  }

  confirmLocation(): void {
    this.hasConfirmedDestination = true;
    this.currentStep = 'SELECT_VEHICLE';
    this.updateAllVehiclesEstimates();
    this.loadNearbyDrivers(this.pickupLat, this.pickupLng);
    this.recalculateAuthoritativeQuote();

    setTimeout(() => {
      this.initMap();
      if (this.googleMap) {
        this.drawGoogleRoute();
      }
    }, 150);
  }

  goBackToSearch(): void {
    this.clearDestination();
    this.currentStep = 'SEARCH_DESTINATION';
    this.isSelectingDestination = false;
    this.hasConfirmedDestination = false;
    setTimeout(() => this.initMap(), 150);
  }

  goBackToLocationMap(): void {
    this.currentStep = 'CONFIRM_LOCATION_MAP';
    setTimeout(() => {
      this.initMap();
      if (this.googleMap) {
        this.plotGoogleDestMarker();
      }
    }, 150);
  }

  clearDestination(): void {
    ++this.destinationRequest;
    this.destinationLocation = '';
    this.hasConfirmedDestination = false;
    this.googlePlacesSuggestions = [];
    this.isSearchingPlaces = false;
    this.googleDestMarker?.setMap(null);
    this.directionsRenderer?.setMap(null);
    this.directionsRenderer = null;
    this.destinationSearchQuery = '';
    this.filteredSuggestions = [...this.allSuggestions];
    this.isSelectingDestination = true;
  }

  showPickupSearchModal: boolean = false;
  pickupSearchQuery: string = '';
  pickupPlaceSuggestions: AutoCompletePlace[] = [];
  isSearchingPickupPlaces: boolean = false;

  openPickupPicker(): void {
    this.isSelectingDestination = false;
    this.destinationRequest++;
    this.isSearchingPlaces = false;
    this.clearPickupSearch();
    this.showPickupSearchModal = true;
  }

  clearPickupSearch(): void {
    ++this.pickupRequest;
    this.pickupSearchQuery = '';
    this.pickupPlaceSuggestions = [];
    this.isSearchingPickupPlaces = false;
  }

  closePickupPicker(): void {
    this.clearPickupSearch();
    this.showPickupSearchModal = false;
  }

  async onPickupSearchChange(): Promise<void> {
    const request = ++this.pickupRequest;
    const q = this.pickupSearchQuery.trim();
    this.pickupPlaceSuggestions = [];
    this.isSearchingPickupPlaces = !!q;
    if (!q) return;
    try {
      const places = await this.googleMapService.getPlaces(q, this.googleApiKey);
      if (request === this.pickupRequest) this.pickupPlaceSuggestions = places || [];
    } catch {
      if (request === this.pickupRequest) this.errorMessage = 'Could not search for pickup locations.';
    } finally {
      if (request === this.pickupRequest) {
        this.isSearchingPickupPlaces = false;
        this.cdr.markForCheck();
      }
    }
  }

  async selectPickupPlace(place: AutoCompletePlace): Promise<void> {
    const previous = this.pickupLocation;
    this.pickupLocation = place.address || place.title;
    this.closePickupPicker();
    if (place.lat && place.lng) {
      this.pickupLat = place.lat;
      this.pickupLng = place.lng;
    } else {
      try {
        const coords = await this.googleMapService.geoCode(place.address, this.googleApiKey);
        if (coords) {
          this.pickupLat = coords.lat;
          this.pickupLng = coords.lng;
        }
      } catch {
        this.pickupLocation = previous;
        this.errorMessage = 'Could not locate this pickup. Drag the pickup pin instead.';
        return;
      }
    }
    this.recenterMap();
    this.loadNearbyDrivers(this.pickupLat, this.pickupLng);
    if (this.hasConfirmedDestination) this.drawGoogleRoute();
    this.recalculateAuthoritativeQuote();
    if (this.googleMap) {
      this.plotGooglePickupMarker();
    }
    this.cdr.detectChanges();
  }

  useCurrentLocationForPickup(): void {
    this.closePickupPicker();
    this.detectCurrentLocation();
  }

  toggleThemeMode(): void {
    this.themeService.toggleTheme();
    setTimeout(() => this.updateMapTiles(), 100);
  }

  // ==========================================
  // VEHICLE SELECTION & FILTERING
  // ==========================================
  get displayedVehiclesList(): DynamicVehicleCard[] {
    if (this.activeCategory === 'RENTALS' || this.activeCategory === 'OUTSTATION') {
      // Rentals and Outstation are strictly only for cars (Mini, Prime Sedan, Prime SUV)
      return this.vehiclesList.filter(v => {
        const cat = (v.category || '').toUpperCase();
        const code = (v.code || '').toUpperCase();
        const name = (v.name || '').toUpperCase();
        const isCar = cat === 'HATCHBACK' || cat === 'SEDAN' || cat === 'SUV' || cat === 'CAR' ||
                      name.includes('MINI') || name.includes('SEDAN') || name.includes('SUV') ||
                      code.includes('MINI') || code.includes('SEDAN') || code.includes('SUV');
        return isCar && cat !== 'BIKE' && cat !== 'AUTO' && cat !== 'EQUIPMENT';
      });
    }
    if (this.activeCategory === 'EQUIPMENT') {
      return this.vehiclesList.filter(v => (v.category || '').toUpperCase() === 'EQUIPMENT');
    }
    return this.vehiclesList.filter(v => (v.category || '').toUpperCase() !== 'EQUIPMENT');
  }

  updateAllVehiclesEstimates(): void {
    if (!this.vehiclesList || this.vehiclesList.length === 0) return;

    this.vehiclesList.forEach(v=>v.fare=0);
  }

  setCategory(cat: 'DAILY_RIDES' | 'RENTALS' | 'OUTSTATION' | string): void {
    if (this.activeCategory !== cat) {
      this.scheduledPickupIso = this.scheduledReturnIso = '';
      this.scheduleDisplayString = this.roundTripDisplayString = '';
      this.hasStop = false;
      this.outstationMode = 'ONE_WAY';
      this.hasConfirmedDestination = false;
      this.destinationLocation = this.destinationSearchQuery = '';
      this.currentStep = 'SEARCH_DESTINATION';
      this.currentRentalStep = 'SELECT_PACKAGE_AND_CAR';
      setTimeout(() => this.initMap());
    }
    this.activeCategory = cat;
    this.updateAllVehiclesEstimates();
    const available = this.displayedVehiclesList;
    if (available.length > 0) {
      const isCurrentValid = this.selectedVehicle && available.some(v => v.id === this.selectedVehicle?.id);
      if (!isCurrentValid) {
        const defaultCar = available.find(v => v.code === 'PROD_MINI' || (v.name && v.name.toLowerCase().includes('mini'))) || available.find(v => (v.category || '').toUpperCase() === 'SEDAN') || available[0];
        this.selectedVehicle = defaultCar;
      }
    }
    this.recalculateAuthoritativeQuote();
    this.cdr.detectChanges();
  }

  // The picker uses local calendar days.
  buildWheelDays(): void {
    const days: { label: string; date: Date }[] = [];
    const now = new Date();
    for (let i = 0; i < 7; i++) {
      const d = new Date(now);
      d.setDate(now.getDate() + i);
      let label = '';
      if (i === 0) label = 'Today';
      else if (i === 1) label = 'Tomorrow';
      else {
        label = d.toLocaleDateString('en-US', { day: '2-digit', month: 'short' });
      }
      days.push({ label, date: d });
    }
    this.wheelDays = days;
  }

  initScheduleStrings(): void {
    const now = new Date();
    now.setMinutes(now.getMinutes() + 15);
    this.selectedLeaveDayIndex = now.toDateString() === new Date().toDateString() ? 0 : 1;
    let hours = now.getHours();
    const period = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12 || 12;
    const hourStr = String(hours);
    
    this.selectedLeaveHour = hourStr;
    this.selectedLeaveMinute = String(now.getMinutes()).padStart(2, '0');
    this.selectedLeavePeriod = period;

    // Default to Instant Ride (Ride Now). scheduledPickupIso remains empty until customer schedules.
    this.scheduledPickupIso = '';
    this.scheduleDisplayString = '';
  }

  clearSchedule(e?: Event): void {
    if (e) e.stopPropagation();
    this.scheduledReturnIso = this.roundTripDisplayString = '';
    this.scheduledPickupIso = '';
    this.scheduleDisplayString = '';
    this.recalculateAuthoritativeQuote();
    this.cdr.detectChanges();
  }

  computeIsoTimestamps(): void {
    const leaveDate = new Date(this.wheelDays[this.selectedLeaveDayIndex].date);
    let lHour = parseInt(this.selectedLeaveHour, 10);
    if (this.selectedLeavePeriod === 'PM' && lHour < 12) lHour += 12;
    if (this.selectedLeavePeriod === 'AM' && lHour === 12) lHour = 0;
    leaveDate.setHours(lHour, parseInt(this.selectedLeaveMinute, 10), 0, 0);

    const pad = (n: number) => n.toString().padStart(2, '0');
    this.scheduledPickupIso = `${leaveDate.getFullYear()}-${pad(leaveDate.getMonth() + 1)}-${pad(leaveDate.getDate())}T${pad(leaveDate.getHours())}:${pad(leaveDate.getMinutes())}:00`;

    if (this.outstationMode === 'ROUND_TRIP') {
      const returnDate = new Date(this.wheelDays[this.selectedReturnDayIndex].date);
      let rHour = parseInt(this.selectedReturnHour, 10);
      if (this.selectedReturnPeriod === 'PM' && rHour < 12) rHour += 12;
      if (this.selectedReturnPeriod === 'AM' && rHour === 12) rHour = 0;
      returnDate.setHours(rHour, parseInt(this.selectedReturnMinute, 10), 0, 0);

      this.scheduledReturnIso = `${returnDate.getFullYear()}-${pad(returnDate.getMonth() + 1)}-${pad(returnDate.getDate())}T${pad(returnDate.getHours())}:${pad(returnDate.getMinutes())}:00`;
      this.roundTripDisplayString = `${this.scheduleDisplayString} — ${this.wheelDays[this.selectedReturnDayIndex].label}, ${this.selectedReturnHour}:${this.selectedReturnMinute} ${this.selectedReturnPeriod}`;
    }
  }

  loadCatalogAndRentalPackages(): void {
    if (!isPlatformBrowser(this.platformId)) {
      this.clearUnavailableVehicles();
      this.loadDefaultRentalPackages();
      return;
    }

    this.isLoadingProducts = true;
    
    // 1. Fetch dynamic products from backend
    forkJoin({products:this.bookingService.bookableProducts(), catalog:this.bookingService.vehicleCatalog()}).subscribe({
      next: ({products:res,catalog}) => {
        this.catalog = catalog.data || [];
        this.isLoadingProducts = false;
        const products = res?.data || (Array.isArray(res) ? res : []);
        this.allProducts = products.filter(p => p.active !== false);
        this.buildVehicleCards();
        this.recalculateAuthoritativeQuote();
      },
      error: () => {
        this.isLoadingProducts = false;
        this.clearUnavailableVehicles();
        this.recalculateAuthoritativeQuote();
      }
    });

    // 2. Fetch dynamic rental packages from backend
    this.isLoadingPackages = true;
    this.bookingService.getActiveRentalPackages().subscribe({
      next: (res) => {
        this.isLoadingPackages = false;
        const pkgs = res?.data || (Array.isArray(res) ? res : []);
        if (Array.isArray(pkgs) && pkgs.length > 0) {
          this.rentalPackages = pkgs.filter(p => p.active !== false);
          this.selectedRentalPackage = this.rentalPackages[0];
        } else {
          this.loadDefaultRentalPackages();
        }
        this.recalculateAuthoritativeQuote();
      },
      error: () => {
        this.isLoadingPackages = false;
        this.loadDefaultRentalPackages();
        this.recalculateAuthoritativeQuote();
      }
    });
  }

  loadDefaultRentalPackages(): void {
    this.rentalPackages = [
      { id: 1, name: '1 hr 10 km', vehicleCategory: 'ALL', includedHours: 1, includedKm: 10, basePackageFare: 349, extraKmPrice: 11, extraHourPrice: 90, bookingFee: 18, taxPercentage: 5, active: true },
      { id: 2, name: '2 hr 20 km', vehicleCategory: 'ALL', includedHours: 2, includedKm: 20, basePackageFare: 649, extraKmPrice: 11, extraHourPrice: 90, bookingFee: 18, taxPercentage: 5, active: true },
      { id: 3, name: '4 hr 40 km', vehicleCategory: 'ALL', includedHours: 4, includedKm: 40, basePackageFare: 1199, extraKmPrice: 11.5, extraHourPrice: 95, bookingFee: 18, taxPercentage: 5, active: true },
      { id: 4, name: '8 hr 80 km', vehicleCategory: 'ALL', includedHours: 8, includedKm: 80, basePackageFare: 2199, extraKmPrice: 12, extraHourPrice: 100, bookingFee: 18, taxPercentage: 5, active: true }
    ];
    this.selectedRentalPackage = this.rentalPackages[2];
  }

  clearUnavailableVehicles(): void {
    this.vehiclesList = [];
    this.selectedVehicle = null;
    this.currentQuotation = null;
    this.errorMessage = 'No priced vehicles are available. Please try again later.';
  }

  buildVehicleCards(): void {
    const cards: DynamicVehicleCard[] = [];
    const orderKeys = ['PROD_AUTO', 'PROD_BIKE', 'PROD_SCOOTER', 'PROD_MINI', 'PROD_SEDAN', 'PROD_SUV'];
    const rideProducts = this.allProducts.filter(p => orderKeys.includes(p.code) || (p.productType === 'RIDE' && this.bookingService.variants(this.catalog,p.id).length > 0));

    // Order priority mapping matching Figma Screenshot 2/3
    const figmaVehicleSpecs: { [code: string]: { name: string; fare: number; eta: string; icon: string; seats: number; tag: string; nearbyDriversCount: number } } = {
      'PROD_AUTO': { name: 'Auto', fare: 143, eta: '4 min • Drop by 11:39 PM', icon: '🛺', seats: 3, tag: 'Reliable 3-wheeler auto rickshaw', nearbyDriversCount: 8 },
      'PROD_BIKE': { name: 'Bike', fare: 98, eta: '4 min • Drop by 11:39 PM', icon: '🏍️', seats: 1, tag: 'Fastest 2-wheeler city bike ride', nearbyDriversCount: 18 },
      'PROD_SCOOTER': { name: 'Scooter', fare: 100, eta: '3 min • Drop by 11:38 PM', icon: '🛵', seats: 1, tag: 'Easy city gearless scooter ride', nearbyDriversCount: 12 },
      'PROD_MINI': { name: 'Mini', fare: 243, eta: '4 min • Drop by 11:39 PM', icon: '🚗', seats: 4, tag: 'Affordable, compact 4-seater hatchback', nearbyDriversCount: 15 },
      'PROD_SEDAN': { name: 'Prime Sedan', fare: 165, eta: '3 min • Drop by 11:38 PM', icon: '🚘', seats: 4, tag: 'Spacious top-rated sedans with extra legroom', nearbyDriversCount: 22 },
      'PROD_SUV': { name: 'Prime SUV', fare: 225, eta: '1 min • Drop by 11:36 PM', icon: '🚙', seats: 6, tag: 'Spacious SUVs', nearbyDriversCount: 43 }
    };

    if (rideProducts.length > 0) {
      // Sort in Figma order: Auto -> Bike -> Scooter -> Mini -> Sedan -> SUV
      const orderKeys = ['PROD_AUTO', 'PROD_BIKE', 'PROD_SCOOTER', 'PROD_MINI', 'PROD_SEDAN', 'PROD_SUV'];
      const sortedProducts = [...rideProducts].sort((a, b) => {
        let idxA = orderKeys.indexOf(a.code);
        let idxB = orderKeys.indexOf(b.code);
        if (idxA === -1) idxA = 99;
        if (idxB === -1) idxB = 99;
        return idxA - idxB;
      });

      sortedProducts.forEach(p => {
        const spec = figmaVehicleSpecs[p.code] || {
          name: p.name,
          fare: 0,
          eta: '3 min away',
          icon: '🚗',
          seats: 4,
          tag: 'Comfortable ride'
        };

        const variants = this.bookingService.variants(this.catalog, p.id);
        for (const variant of variants.length ? variants : [{}]) cards.push({
          id: variant.id || p.id,
          vehicleModelId: variant.vehicleModelId,
          vehicleSubModelId: variant.vehicleSubModelId,
          productId: p.id,
          code: p.code,
          name: variant.name || spec.name,
          category: p.category || 'SEDAN',
          tag: variant.description || spec.tag,
          seats: p.category === 'CARGO' ? 'Payload' :
            variant.description?.match(/^(\d+-\d+) seats$/)?.[1] || variant.seatCount || spec.seats,
          fare: spec.fare,
          eta: 'Checking availability',
          icon: spec.icon,
          imageUrl: variant.imageUrl || this.bookingService.imageSource(p.imageUrl),
          fleet: ['Verified fleet'],
          baseFareForPackage: spec.fare,
          extraKmRate: 15.0,
          extraMinRate: 1.5,
          description: p.description || spec.tag,
          nearbyDriversCount: 0
        });
      });
      this.vehiclesList = cards;
        if (this.nearbyActiveDrivers.length > 0) { this.applyNearbyDriversToVehicles(this.nearbyActiveDrivers); } else { this.loadNearbyDrivers(); }
    } else {
      this.clearUnavailableVehicles();
    }

    this.updateAllVehiclesEstimates();
    const available = this.displayedVehiclesList;
    this.selectInitialOrPreferredVehicle(available);
  }

  setOutstationMode(mode: 'ONE_WAY' | 'ROUND_TRIP'): void {
    if (this.outstationMode === mode) return;
    this.outstationMode = mode;
    this.scheduledReturnIso = this.roundTripDisplayString = '';
    if (mode === 'ROUND_TRIP') this.openScheduleModal();
    this.updateAllVehiclesEstimates();
    this.recalculateAuthoritativeQuote();
    this.cdr.detectChanges();
  }

  selectRentalPackage(pkg: RentalPackage): void {
    this.selectedRentalPackage = pkg;
    this.updateAllVehiclesEstimates();
    this.recalculateAuthoritativeQuote();
    this.cdr.detectChanges();
  }

  get selectedVehicleDriversCount(): number {
    return (this.selectedVehicle && this.selectedVehicle.nearbyDriversCount !== undefined) ? this.selectedVehicle.nearbyDriversCount : 0;
  }

  selectVehicle(v: DynamicVehicleCard): void {
    this.selectedVehicle = v;
    this.plotGoogleNearbyCabs();
    if (this.nearbyActiveDrivers && this.nearbyActiveDrivers.length > 0) {
      this.applyNearbyDriversToVehicles(this.nearbyActiveDrivers);
    }
    this.recalculateAuthoritativeQuote();
    this.cdr.detectChanges();
  }

  openVehicleInfo(v: DynamicVehicleCard, e: Event): void {
    e.stopPropagation();
    this.activeVehicleInfoModal = v;
  }

  closeVehicleInfo(): void {
    this.activeVehicleInfoModal = null;
  }

  scheduleError = '';
  get roundTrip(): boolean {
    return this.activeCategory === 'OUTSTATION' && this.outstationMode === 'ROUND_TRIP';
  }

  openScheduleModal(): void {
    this.scheduleError = '';
    if (!this.scheduledPickupIso) {
      this.buildWheelDays();
      this.initScheduleStrings();
    }
    this.showScheduleModal = true;
  }

  closeScheduleModal(): void {
    this.showScheduleModal = false;
  }

  confirmSchedule(): void {
    const day = this.wheelDays[this.selectedLeaveDayIndex] || { label: 'Today', date: new Date() };
    const dateObj = new Date(day.date || new Date());
    let hour = parseInt(this.selectedLeaveHour || '7', 10);
    if (this.selectedLeavePeriod === 'PM' && hour < 12) hour += 12;
    if (this.selectedLeavePeriod === 'AM' && hour === 12) hour = 0;
    dateObj.setHours(hour, parseInt(this.selectedLeaveMinute || '15', 10), 0, 0);

    if (!(dateObj.getTime() > Date.now())) {
      this.scheduleError = 'Choose a future pickup time.';
      return;
    }
    const previous = [this.scheduledPickupIso, this.scheduledReturnIso, this.scheduleDisplayString, this.roundTripDisplayString];
    const dayLabel = this.selectedLeaveDayIndex === 0 ? 'Today' : (this.selectedLeaveDayIndex === 1 ? 'Tomorrow' : day.label);
    this.scheduleDisplayString = dayLabel + ', ' + this.selectedLeaveHour + ':' + this.selectedLeaveMinute + ' ' + (this.selectedLeavePeriod ? this.selectedLeavePeriod.toLowerCase() : 'pm');
    
    this.computeIsoTimestamps();
    if (this.roundTrip && this.scheduledReturnIso <= this.scheduledPickupIso) {
      [this.scheduledPickupIso, this.scheduledReturnIso, this.scheduleDisplayString, this.roundTripDisplayString] = previous;
      this.scheduleError = 'Return must be after pickup.';
      return;
    }
    this.showScheduleModal = false;
    this.recalculateAuthoritativeQuote();
    this.cdr.detectChanges();
  }

  openPaymentModeModal(): void {
    this.tempPaymentMode = this.paymentMode;
    this.showPaymentModeModal = true;
    this.cdr.detectChanges();
  }

  selectPaymentMode(mode: 'Cash' | 'Online'): void {
    this.tempPaymentMode = mode;
    this.paymentMode = mode;
    this.cdr.detectChanges();
  }

  updatePaymentMode(): void {
    this.paymentMode = this.tempPaymentMode;
    this.showPaymentModeModal = false;
    this.cdr.detectChanges();
  }

  /**
   * Generates authoritative server quotation using POST /api/v1/bookings/quote
   */
  private quoteVersion = 0;
  recalculateAuthoritativeQuote(): void {
    const version = ++this.quoteVersion;
    this.currentQuotation = null;
    this.isCalculatingFare = false;
    if (this.activeCategory === 'DAILY_RIDES' && !this.hasConfirmedDestination) return;
    if (!this.selectedVehicle || (this.activeCategory === 'RENTALS' && !this.selectedRentalPackage)) return;

    let bType = 'LOCAL_RIDE';
    let dist = 0;
    let hours = 0;

    if (this.activeCategory === 'RENTALS') {
      bType = 'RENTAL';
      dist = this.selectedRentalPackage ? this.selectedRentalPackage.includedKm : 40.0;
      hours = this.selectedRentalPackage ? this.selectedRentalPackage.includedHours : 4.0;
    } else if (this.activeCategory === 'OUTSTATION') {
      bType = 'OUTSTATION';
      if (!this.hasConfirmedDestination) {
        this.isCalculatingFare = false;
        return;
      }
      dist = 0;
      hours = this.roundTrip && this.scheduledReturnIso
        ? (Date.parse(this.scheduledReturnIso) - Date.parse(this.scheduledPickupIso)) / 3600000 : 0;
    } else if (this.activeCategory === 'EQUIPMENT') {
      bType = 'HEAVY_EQUIPMENT';
      dist = 10.0;
      hours = this.machineryDurationHours;
    }

    const quoteReq: QuotationRequest = {
      bookingType: bType,
      productId: this.selectedVehicle.productId,
      pickupLatitude: this.pickupLat,
      pickupLongitude: this.pickupLng,
      dropLatitude: this.activeCategory === 'RENTALS' ? undefined : this.destLat,
      dropLongitude: this.activeCategory === 'RENTALS' ? undefined : this.destLng,
      pickupAddress: this.pickupLocation,
      destinationAddress: this.destinationLocation,
      scheduledPickupAt: this.scheduledPickupIso || undefined,
      returnAt: (this.outstationMode === 'ROUND_TRIP' && this.scheduledReturnIso) ? this.scheduledReturnIso : undefined,
      rentalPackageId: bType === 'RENTAL' && this.selectedRentalPackage ? this.selectedRentalPackage.id : undefined,
      rentalPackageName: bType === 'RENTAL' && this.selectedRentalPackage ? this.selectedRentalPackage.name : undefined,
      outstationTripType: bType === 'OUTSTATION' ? this.outstationMode : undefined,
      distanceKm: dist,
      durationHours: hours,
      waitingMinutes: 0,
      operatorRequired: this.operatorRequired
    };

    if (this.displayedVehiclesList.length) {
      for (const vehicle of this.displayedVehiclesList) {
        if (vehicle === this.selectedVehicle) continue;
        this.bookingService.getAuthoritativeQuote({ ...quoteReq, productId: vehicle.productId }).subscribe({
          next: res => {
            if (version === this.quoteVersion && res.data) vehicle.fare = res.data.totalEstimatedFare;
          },
          error: () => { /* The selected vehicle always requires a fresh quote. */ }
        });
      }
    }

    this.isCalculatingFare = true;
    this.bookingService.getAuthoritativeQuote(quoteReq).subscribe({
      next: (res) => {
        if (version !== this.quoteVersion) return;
        this.isCalculatingFare = false;
        if (res && res.data) {
          this.currentQuotation = res.data;
          if (this.errorMessage.startsWith('Waiting for an updated fare') || this.errorMessage.startsWith('Pricing unavailable')) this.errorMessage = '';
          const q = res.data;
          const bd = q.itemizedFareBreakdown || {};

          this.estimatedFareDetails = {
            baseFare: bd.baseAmount || 0,
            distanceAmount: bd.distanceAmount || 0,
            timeAmount: bd.timeAmount || 0,
            extraKmCharge: bd.distanceAmount || 0,
            nightAllowance: bd.waitingAmount || bd.nightTimeAllowance || 0,
            driverAllowance: bd.driverAmount || bd.driverDailyAllowance || 0,
            taxes: bd.taxAmount || 0,
            convenienceFee: bd.bookingFee || 18,
            totalFare: q.totalEstimatedFare || bd.totalAmount || 0
          };

          if (this.selectedVehicle) {
            this.selectedVehicle.fare = q.totalEstimatedFare ?? this.selectedVehicle.fare;
          }
        }
      },
      error: () => {
        if (version !== this.quoteVersion) return;
        this.isCalculatingFare = false;
        if (this.selectedVehicle) this.selectedVehicle.fare=0;
        this.errorMessage='Pricing unavailable for this vehicle. Choose another or retry.';
      }
    });
  }



  openReviewBooking(): void {
    this.showReviewBookingSheet = true;
  }

  closeReviewBooking(): void {
    this.showReviewBookingSheet = false;
  }

    checkInitialLocationPermission(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    const asked = localStorage.getItem('rentron_location_asked');
    if (!asked && this.activeCategory === 'DAILY_RIDES') {
      setTimeout(() => {
        this.showLocationPermissionModal = true;
      }, 300);
    }
  }

  requestLocationAccess(): void {
    if (isPlatformBrowser(this.platformId)) {
      localStorage.setItem('rentron_location_asked', 'true');
      this.googleMapService.getCurrentPositionRobust().then(async (pos) => {
        this.pickupLat = pos.latitude;
        this.pickupLng = pos.longitude;
        try {
          const place = await this.googleMapService.getPlaceDetails(this.pickupLat, this.pickupLng, this.googleApiKey);
          if (place && place.address) {
            this.pickupLocation = place.address;
          } else {
            this.pickupLocation = 'Current Location (' + pos.latitude.toFixed(4) + ', ' + pos.longitude.toFixed(4) + ')';
          }
        } catch {
          this.pickupLocation = 'Current Location (' + pos.latitude.toFixed(4) + ', ' + pos.longitude.toFixed(4) + ')';
        }
        this.showLocationPermissionModal = false;
        this.showContactPickerModal = true;
        if (this.googleMap) {
          this.googleMap.panTo({ lat: this.pickupLat, lng: this.pickupLng });
          this.plotGooglePickupMarker();
        }
        if (this.hasConfirmedDestination) {
          this.drawGoogleRoute();
          this.recalculateAuthoritativeQuote();
        }
      }).catch((err) => {
        console.warn('Location request error in booking flow:', err);
        this.showLocationPermissionModal = false;
        this.showContactPickerModal = true;
      });
    }
  }

  dismissLocationAccess(): void {
    if (isPlatformBrowser(this.platformId)) {
      localStorage.setItem('rentron_location_asked', 'true');
    }
    this.showLocationPermissionModal = false;
    this.showContactPickerModal = true;
  }

  confirmRideRecipient(): void {
    this.showContactPickerModal = false;
  }

  skipRideRecipient(): void {
    this.rideRecipient = 'MYSELF';
    this.showContactPickerModal = false;
  }



  
  openEditStopModal(): void {
    this.stopSearchQuery = this.hasStop ? this.stopAddress : '';
    this.stopPlaceSuggestions = [];
    this.showEditStopModal = true;
  }

  closeEditStopModal(): void {
    this.showEditStopModal = false;
  }

  onStopSearchInput(): void {
    const q = (this.stopSearchQuery || '').trim();
    if (!q || q.length < 2) {
      this.stopPlaceSuggestions = [];
      return;
    }
    this.isSearchingStopPlaces = true;
    this.googleMapService.getPlaces(q, this.googleApiKey).then(places => {
      this.stopPlaceSuggestions = places || [];
      this.isSearchingStopPlaces = false;
    }).catch(() => {
      this.isSearchingStopPlaces = false;
    });
  }

  async selectStopPlace(place: AutoCompletePlace): Promise<void> {
    const address = place.address || place.title;
    try {
      const point = place.lat && place.lng ? { lat: place.lat, lng: place.lng }
        : await this.googleMapService.geoCode(address);
      this.stopAddress = address;
      this.stopLat = point.lat;
      this.stopLng = point.lng;
      this.hasStop = true;
      this.showEditStopModal = false;
      this.drawRouteOnMap();
      this.recalculateAuthoritativeQuote();
    } catch {
      this.errorMessage = 'Could not locate the stop. Choose another address.';
    }
  }

  saveStopManual(address: string): void {
    if (address.trim()) this.selectStopPlace({ title: address.trim(), address: address.trim() });
  }

  removeStop(e?: Event): void {
    if (e) e.stopPropagation();
    this.hasStop = false;
    this.stopAddress = '';
    this.stopLat = 0;
    this.stopLng = 0;
    this.showEditStopModal = false;
    this.drawRouteOnMap();
    this.recalculateAuthoritativeQuote();
    this.cdr.detectChanges();
  }

  dismissRideScheduledSuccess(): void {
    this.showRideScheduledSuccessModal = false;
    if (this.confirmedBookingReference) {
      this.router.navigate(['/track'], { queryParams: { bookingId: this.confirmedBookingReference.id } });
    } else {
      this.router.navigate(['/bookings'], { queryParams: { tab: 'Scheduled' } });
    }
  }


  loadRazorpayScript(): Promise<boolean> {
    return new Promise((resolve) => {
      if (typeof window === 'undefined') {
        resolve(false);
        return;
      }
      if ((window as any).Razorpay) {
        resolve(true);
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.async = true;
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.head.appendChild(script);
    });
  }

  confirmAndDispatchBooking(): void {
    if (!this.selectedVehicle) return;

    if (this.isBookingSubmitting || !this.validateTrip()) return;
    this.isBookingSubmitting = true;
    this.errorMessage = '';

    let bookingType = 'LOCAL_RIDE';
    let packageId: number | undefined = undefined;

    if (this.activeCategory === 'RENTALS') {
      bookingType = 'RENTAL';
      packageId = this.selectedRentalPackage ? this.selectedRentalPackage.id : undefined;
    } else if (this.activeCategory === 'OUTSTATION') {
      bookingType = 'OUTSTATION';
    } else if (this.activeCategory === 'EQUIPMENT') {
      bookingType = 'HEAVY_EQUIPMENT';
    }

    const payload: any = {
      productId: this.selectedVehicle.productId,
      bookingType,
      vehicleModelId:this.selectedVehicle.vehicleModelId,
      vehicleSubModelId:this.selectedVehicle.vehicleSubModelId,
      rentalPackageId: packageId,
      outstationTripType: this.activeCategory === 'OUTSTATION' ? this.outstationMode : undefined,
      pickupLatitude: this.pickupLat,
      pickupLongitude: this.pickupLng,
      pickupAddress: this.pickupLocation,
      dropLatitude: this.activeCategory === 'RENTALS' ? undefined : this.destLat,
      dropLongitude: this.activeCategory === 'RENTALS' ? undefined : this.destLng,
      dropAddress: this.activeCategory === 'RENTALS' ? undefined : this.destinationLocation,
      stopAddress: this.hasStop ? this.stopAddress : undefined,
      stopLatitude: this.hasStop ? this.stopLat : undefined,
      stopLongitude: this.hasStop ? this.stopLng : undefined,
      paymentMethod: this.paymentMode.toUpperCase(),
      scheduledPickupAt: this.scheduledPickupIso || undefined,
      returnAt: this.outstationMode === 'ROUND_TRIP' ? this.scheduledReturnIso : undefined,
      operatorRequired: this.operatorRequired,
      rentalPackage: packageId ? this.selectedRentalPackage?.name : undefined,
      distanceKm: this.currentQuotation?.estimatedDistanceKm,
      durationHours: this.currentQuotation?.estimatedDurationHours,
      estimatedFare: this.currentQuotation?.totalEstimatedFare
    };

    this.bookingService.createBooking(payload).subscribe({
      next: (res) => {
        this.isBookingSubmitting = false;
        const b = res?.data || res;
        this.confirmedBookingReference = b;
        this.showReviewBookingSheet = false;

        const postBookingNav = (bookingRef: any) => {
          if (this.scheduledPickupIso) {
            this.showRideScheduledSuccessModal = true;
          } else {
            this.router.navigate(['/track'], { queryParams: { bookingId: bookingRef.id } });
          }
        };

        // Per user requirement: Do NOT collect payment upfront before driver accepts.
        // Whether Cash or Online/UPI, dispatch the booking and navigate to live tracking/radar.
        // If Online/UPI is selected, payment will be collected once a nearby driver accepts the ride.
        postBookingNav(b);
      },
      error: (err) => {
        this.isBookingSubmitting = false;
        if(err.status===409) this.recalculateAuthoritativeQuote();
        this.errorMessage = err?.error?.message || 'Failed to confirm booking. Please try again.';
      }
    });
  }

  goHome(): void {
    this.router.navigate(['/home']);
  }

  goToMyBookings(): void {
    this.showRideScheduledSuccessModal = false;
    this.router.navigate(['/bookings']);
  }

  // --- Rental Flow Helpers (Figma Screenshot 1) ---
  openRentalRulesModal(): void {
    this.showRentalRulesModal = true;
  }

  closeRentalRulesModal(): void {
    this.showRentalRulesModal = false;
  }

  openVehicleInfoModal(v: DynamicVehicleCard, event?: Event): void {
    if (event) event.stopPropagation();
    this.activeVehicleInfoModal = v;
  }

  closeVehicleInfoModal(): void {
    this.activeVehicleInfoModal = null;
  }

  proceedToRentalConfirmPickup(): void {
    this.currentRentalStep = 'CONFIRM_PICKUP';
    setTimeout(() => this.initMap());
    if (isPlatformBrowser(this.platformId)) {
      setTimeout(() => {
        if (this.googleMap && typeof google !== 'undefined' && google.maps) {
          google.maps.event.trigger(this.googleMap, 'resize');
        }
      }, 200);
    }
  }

  backToRentalPackageSelect(): void {
    setTimeout(() => this.initMap());
    this.currentRentalStep = 'SELECT_PACKAGE_AND_CAR';
  }

  confirmRentalPickup(): void {
    this.confirmAndDispatchBooking();
  }

  // --- Outstation Flow Helpers (Figma Screenshot 2) ---
  selectOutstationCity(dest: { name: string; state: string; address: string; lat: number; lng: number }): void {
    this.destinationLocation = dest.address;
    this.destLat = dest.lat;
    this.destLng = dest.lng;
    this.destinationSearchQuery = dest.name;
    this.hasConfirmedDestination = true;
    this.currentStep = 'SELECT_VEHICLE';

    // Calculate routing & quote
    this.plotGoogleDestMarker();
    this.drawRouteOnMap();
    this.updateAllVehiclesEstimates();
    this.recalculateAuthoritativeQuote();
    this.cdr.detectChanges();
  }

  openOutstationScheduleModal(): void {
    this.showScheduleModal = true;
  }

  private validateTrip(): boolean {
    this.errorMessage = '';
    if (this.scheduledPickupIso && !(Date.parse(this.scheduledPickupIso) > Date.now())
        || this.roundTrip && (!this.scheduledPickupIso || this.scheduledReturnIso <= this.scheduledPickupIso)) {
      this.openScheduleModal();
      this.scheduleError = 'Choose a future pickup and a later return for round trips.';
      return false;
    }
    if (!this.currentQuotation || this.currentQuotation.productId !== this.selectedVehicle?.productId || !this.currentQuotation.totalEstimatedFare) {
      this.errorMessage = 'Waiting for an updated fare. Please try again.';
      if (!this.isCalculatingFare) this.recalculateAuthoritativeQuote();
      return false;
    }
    return true;
  }

  openReviewBookingSheet(): void {
    if (!this.validateTrip()) return;
    this.showReviewBookingSheet = true;
  }

  closeReviewBookingSheet(): void {
    this.showReviewBookingSheet = false;
  }

  confirmOutstationFromReview(): void {
    this.showReviewBookingSheet = false;
    this.confirmAndDispatchBooking();
  }

}