import { Injectable, NgZone, inject } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

declare var google: any;

export interface AutoCompletePlace {
  title: string;
  address: string;
  placeId?: string;
  lat?: number;
  lng?: number;
}

@Injectable({
  providedIn: 'root'
})
export class GoogleMapService {
  private zone = inject(NgZone);

  googleMaps: any = null;
  private _places = new BehaviorSubject<AutoCompletePlace[]>([]);
  private loading?: Promise<any>;
  readonly defaultKey = 'AIzaSyB2dovGx2YDfHA8AKmPsOSp4UAx158pEDs';

  get places() {
    return this._places.asObservable();
  }

  loadGoogleMaps(apikey = this.defaultKey): Promise<any> {
    const win = (typeof window !== 'undefined' ? window : {}) as any;
    if (win.google && win.google.maps) {
      this.googleMaps = win.google.maps;
      return Promise.resolve(win.google.maps);
    }

    if (this.loading) return this.loading;
    this.loading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://maps.googleapis.com/maps/api/js?key=' + apikey + '&libraries=places';
      script.async = true;
      script.defer = true;
      script.onload = () => {
        this.loading = undefined;
        if (win.google && win.google.maps) {
          this.googleMaps = win.google.maps;
          resolve(win.google.maps);
        } else {
          reject('Google Map SDK is not Available');
        }
      };
      script.onerror = (e) => {
        this.loading = undefined;
        reject(e);
      };
      document.body.appendChild(script);
    });
    return this.loading;
  }

  async trackingMap(el: HTMLElement, booking: any, live: any) {
    const maps = await this.loadGoogleMaps();
    if (!el.isConnected) return;
    const pickup = { lat: booking?.pickupLatitude ?? live?.pickupLatitude, lng: booking?.pickupLongitude ?? live?.pickupLongitude };
    if (pickup.lat == null || pickup.lng == null) return;
    const map = new maps.Map(el, { center: pickup, zoom: 15, disableDefaultUI: true, gestureHandling: 'greedy' });
    const bounds = new maps.LatLngBounds();
    const points: any[] = [];
    const add = (lat: number, lng: number, label: string) => {
      if (lat == null || lng == null) return;
      const position = { lat, lng };
      points.push(position);
      bounds.extend(position);
      new maps.Marker({ map, position, label });
    };
    add(pickup.lat, pickup.lng, 'P');
    add(booking?.stopLatitude ?? live?.stopLatitude, booking?.stopLongitude ?? live?.stopLongitude, 'S');
    add(booking?.dropLatitude ?? live?.dropLatitude, booking?.dropLongitude ?? live?.dropLongitude, 'D');
    if (points.length > 1) {
      const route = new maps.DirectionsRenderer({ map, suppressMarkers: true, preserveViewport: true });
      new maps.DirectionsService().route({
        origin: pickup, destination: points[points.length - 1], travelMode: maps.TravelMode.DRIVING,
        waypoints: points.slice(1, -1).map(location => ({ location }))
      }, (res: any, status: string) => { if (status === 'OK') route.setDirections(res); });
    }
    const driver = new maps.Marker({ map, label: '🚗', title: 'Driver' });
    if (live?.driverLatitude && live?.driverLongitude) {
      driver.setPosition({ lat: live.driverLatitude, lng: live.driverLongitude });
      bounds.extend(driver.getPosition());
    }
    if (points.length > 1 || driver.getPosition()) map.fitBounds(bounds, 42);
    return { map, driver };
  }

  async getPlaces(query: string, apikey?: string): Promise<AutoCompletePlace[]> {
    if (!query || !query.trim() || query.length < 1) {
      this._places.next([]);
      return [];
    }

    let results: AutoCompletePlace[] = [];

    // 1. Try Google Places Autocomplete if available
    try {
      if (!this.googleMaps && apikey) {
        try { this.googleMaps = await this.loadGoogleMaps(apikey); } catch (_) {}
      }

      if (this.googleMaps && this.googleMaps.places) {
        const service = new this.googleMaps.places.AutocompleteService();
        results = await new Promise<AutoCompletePlace[]>((resolve) => {
          service.getPlacePredictions(
            { input: query, componentRestrictions: { country: 'in' } },
            (predictions: any[], status: string) => {
              if (status === 'OK' && predictions && predictions.length > 0) {
                const items: AutoCompletePlace[] = predictions.map(p => ({
                  title: p.structured_formatting?.main_text || p.description.split(',')[0],
                  address: p.description,
                  placeId: p.place_id
                }));
                resolve(items);
              } else {
                resolve([]);
              }
            }
          );
        });
      }
    } catch (e) {
      console.warn('Google places search error:', e);
    }

    if (!results.length && this.googleMaps?.Geocoder) {
      try {
        const response = await new this.googleMaps.Geocoder().geocode({
          address: query, componentRestrictions: { country: 'IN' }
        });
        results = response.results.map((item: any) => ({
          title: item.formatted_address.split(',')[0], address: item.formatted_address,
          lat: item.geometry.location.lat(), lng: item.geometry.location.lng()
        }));
      } catch { /* Let the existing fallback handle unavailable Google services. */ }
    }
    // 2. High-accuracy fallback: OpenStreetMap Nominatim search for Indian places
    if (results.length === 0) {
      try {
        const resp = await fetch(`https://nominatim.openstreetmap.org/search?format=json&countrycodes=in&limit=8&q=${encodeURIComponent(query)}`, {
          headers: { 'Accept': 'application/json' }
        });
        if (resp.ok) {
          const list = await resp.json();
          if (Array.isArray(list) && list.length > 0) {
            results = list.map((item: any) => ({
              title: item.name || item.display_name.split(',')[0].trim(),
              address: item.display_name,
              lat: parseFloat(item.lat),
              lng: parseFloat(item.lon)
            }));
          }
        }
      } catch (err) {
        console.warn('Nominatim search fallback error:', err);
      }
    }

    this.zone.run(() => {
      this._places.next(results);
    });
    return results;
  }

  async geoCode(address: string, googleMaps?: any): Promise<{ lat: number; lng: number }> {
    try {
      const maps = (typeof googleMaps === 'string' ? await this.loadGoogleMaps(googleMaps) : googleMaps) || this.googleMaps || (typeof google !== 'undefined' ? google.maps : null);
      if (maps && maps.Geocoder) {
        const result = await new Promise<{ lat: number; lng: number } | null>((resolve) => {
          const geocoder = new maps.Geocoder();
          geocoder.geocode({ address }, (results: any[], status: string) => {
            if (status === 'OK' && results && results.length > 0) {
              resolve({
                lat: results[0].geometry.location.lat(),
                lng: results[0].geometry.location.lng()
              });
            } else {
              resolve(null);
            }
          });
        });
        if (result) return result;
      }
    } catch (_) {}

    // Fallback to Nominatim geocode
    try {
      const resp = await fetch(`https://nominatim.openstreetmap.org/search?format=json&countrycodes=in&limit=1&q=${encodeURIComponent(address)}`, {
        headers: { 'Accept': 'application/json' }
      });
      if (resp.ok) {
        const list = await resp.json();
        if (list && list.length > 0) {
          return {
            lat: parseFloat(list[0].lat),
            lng: parseFloat(list[0].lon)
          };
        }
      }
    } catch (_) {}

    throw new Error('Address could not be located');
  }

  async ensureCordovaReady(): Promise<void> {
    if (typeof window === 'undefined') return;
    const win = window as any;
    if (win.cordova && !win._rentronCordovaReady) {
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => resolve(), 3000);
        document.addEventListener('deviceready', () => {
          win._rentronCordovaReady = true;
          clearTimeout(timeout);
          resolve();
        }, { once: true });
      });
    }
  }

  async getCurrentPositionRobust(): Promise<{ latitude: number; longitude: number }> {
    await this.ensureCordovaReady();

    if (typeof window === 'undefined' || !navigator.geolocation) {
      throw new Error('Geolocation unavailable');
    }

    const getWithWatch = (options: PositionOptions): Promise<GeolocationPosition> => {
      return new Promise((resolve, reject) => {
        let finished = false;
        let watchId: number | null = null;

        const cleanup = () => {
          finished = true;
          if (watchId !== null) {
            try { navigator.geolocation.clearWatch(watchId); } catch (_) {}
            watchId = null;
          }
        };

        const timer = setTimeout(() => {
          if (!finished) {
            cleanup();
            reject(new Error('Geolocation timeout'));
          }
        }, (options.timeout || 15000) + 1000);

        // 1. Try getCurrentPosition
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            if (!finished && pos && pos.coords) {
              clearTimeout(timer);
              cleanup();
              resolve(pos);
            }
          },
          (err) => {
            console.warn('getCurrentPosition error in customer robust geolocation:', err);
          },
          options
        );

        // 2. Concurrently watchPosition to capture immediate cached or updated native fix
        try {
          watchId = navigator.geolocation.watchPosition(
            (pos) => {
              if (!finished && pos && pos.coords && (pos.coords.latitude !== 0 || pos.coords.longitude !== 0)) {
                clearTimeout(timer);
                cleanup();
                resolve(pos);
              }
            },
            (err) => {
              console.warn('watchPosition error in customer robust geolocation:', err);
            },
            options
          );
        } catch (e) {
          console.warn('Unable to register watchPosition:', e);
        }
      });
    };

    let pos: GeolocationPosition | null = null;

    // Stage 1: High accuracy GPS with 10-minute cache (returns Google Maps / Android fix immediately)
    try {
      pos = await getWithWatch({ enableHighAccuracy: true, timeout: 15000, maximumAge: 600000 });
    } catch (e1) {
      console.warn('High accuracy GPS attempt 1 failed:', e1);
    }

    // Stage 2: Fallback with relaxed accuracy
    if (!pos) {
      try {
        pos = await getWithWatch({ enableHighAccuracy: false, timeout: 12000, maximumAge: 900000 });
      } catch (e2) {
        console.warn('Network location attempt 2 failed:', e2);
      }
    }

    if (pos && pos.coords) {
      return {
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude
      };
    }

    throw new Error('Unable to retrieve device GPS location');
  }

  async getPlaceDetails(lat: number, lng: number, apikey?: string): Promise<{ title: string; address: string; lat: number; lng: number }> {
    // 1. Try Google Maps Geocoder if loaded or if API key provided
    try {
      let maps = this.googleMaps || (typeof google !== 'undefined' ? google.maps : null);
      if (!maps && apikey) {
        try { maps = await this.loadGoogleMaps(apikey); } catch (_) {}
      }
      if (maps && maps.Geocoder) {
        const result = await new Promise<{ title: string; address: string } | null>((resolve) => {
          const geocoder = new maps.Geocoder();
          geocoder.geocode({ location: { lat, lng } }, (results: any[], status: string) => {
            if (status === 'OK' && results && results.length > 0) {
              const fullAddr = results[0].formatted_address;
              let title = fullAddr.split(',')[0].trim();
              for (const comp of results[0].address_components || []) {
                const types = comp.types || [];
                if (types.includes('sublocality_level_1') || types.includes('sublocality') || types.includes('neighborhood') || types.includes('locality')) {
                  title = comp.long_name;
                  break;
                }
              }
              resolve({ title, address: fullAddr });
            } else {
              resolve(null);
            }
          });
        });

        if (result && result.address) {
          return { title: result.title, address: result.address, lat, lng };
        }
      }
    } catch (e) {
      console.warn('Google reverse geocode error:', e);
    }

    // 2. Fast BigDataCloud Reverse Geocode Client API (free, reliable, instant, no key required)
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const bdcResp = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lng}&localityLanguage=en`, {
        signal: controller.signal
      });
      clearTimeout(timer);
      if (bdcResp.ok) {
        const bdcData = await bdcResp.json();
        if (bdcData) {
          const locality = bdcData.locality || bdcData.city || '';
          const sub = bdcData.principalSubdivision || '';
          const title = locality || (bdcData.localityInfo?.administrative?.[0]?.name) || 'Current Location';
          let full = '';
          if (locality && sub) full = `${locality}, ${sub}, India`;
          else if (locality) full = `${locality}, India`;
          else full = bdcData.countryName || 'India';

          if (title && full) {
            return { title, address: full, lat, lng };
          }
        }
      }
    } catch (bdcErr) {
      console.warn('BigDataCloud reverse geocode error:', bdcErr);
    }

    // 3. High-Accuracy Fallback: OpenStreetMap Nominatim Reverse Geocoding
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const resp = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`, {
        headers: { 'Accept': 'application/json' },
        signal: controller.signal
      });
      clearTimeout(timer);
      if (resp.ok) {
        const data = await resp.json();
        if (data && data.display_name) {
          const a = data.address || {};
          const title = a.neighbourhood || a.suburb || a.road || a.commercial || a.building || a.city_district || a.city || a.town || a.village || data.display_name.split(',')[0].trim();
          return {
            title,
            address: data.display_name,
            lat,
            lng
          };
        }
      }
    } catch (err) {
      console.warn('Nominatim reverse geocode error:', err);
    }

    // 4. Coordinate fallback
    return {
      title: `Location (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
      address: `Latitude: ${lat.toFixed(5)}, Longitude: ${lng.toFixed(5)}`,
      lat,
      lng
    };
  }

  getAddress(lat: number, lng: number, apikey?: string): Promise<string> {
    return this.getPlaceDetails(lat, lng, apikey).then(p => p.address);
  }
}
