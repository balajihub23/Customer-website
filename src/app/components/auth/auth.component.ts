import { validEmail } from '../../core/email-validation';
import { Component, inject, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { Subscription } from 'rxjs';
import { AuthService } from '../../core/services/auth.service';
import { WebSocketService } from '../../core/services/websocket.service';
import { OnInit, OnDestroy } from '@angular/core';

@Component({
  selector: 'app-auth',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule],
  templateUrl: './auth.component.html',
  styleUrl: './auth.component.scss'
})
export class AuthComponent implements OnInit, OnDestroy {
  testOtp: string = '';
  showTestOtpBanner: boolean = false;
  private otpSubscription: Subscription | null = null;
  private authService = inject(AuthService);
  private wsService = inject(WebSocketService);
  private router = inject(Router);

  // Step: 'phone' | 'otp' | 'profile' | 'success'
  step: 'phone' | 'otp' | 'profile' | 'success' = 'phone';

  countryCode: string = '+91';
  phoneNumber: string = '';
  otpDigits: string[] = ['', '', '', '', '', ''];
  
  private cdr = inject(ChangeDetectorRef);
  resendTimer: number = 30;
  timerInterval: any = null;
  loading: boolean = false;
  errorMessage: string = '';

  // Profile Form fields
  profileData = {
    fullName: '',
    email: '',
    city: 'Chennai',
    language: 'English (India)',
    referralCode: ''
  };

  cityOpen = false;
  cityQuery = '';

  get filteredCities(): string[] {
    const query = this.cityQuery.trim().toLowerCase();
    return this.cities.filter(city => city.toLowerCase().includes(query));
  }

  cities = ['Chennai', 'Coimbatore', 'Madurai', 'Salem', 'Trichy', 'Bengaluru', 'Hyderabad'];
  ngOnInit(): void {
    const user = this.authService.getUser();
    if (this.authService.getToken() && user?.id && this.authService.needsRegistration(user)) this.openRegistration(user);

    this.wsService.connect();
    this.otpSubscription = this.wsService.authOtp$.subscribe((event: any) => {
      if (event && event.otp) {
        const cleanInput = this.phoneNumber.replace(/[^0-9]/g, '');
        const eventClean = (event.cleanPhone || event.phone || '').replace(/[^0-9]/g, '');
        if (!cleanInput || !eventClean || cleanInput.endsWith(eventClean) || eventClean.endsWith(cleanInput)) {
          this.handleIncomingOtp(event.otp);
        }
      }
    });
  }

  ngOnDestroy(): void {
    this.clearTimer();
    if (this.otpSubscription) {
      this.otpSubscription.unsubscribe();
      this.otpSubscription = null;
    }
  }

  handleIncomingOtp(otp: string): void {
    if (!otp) return;
    this.testOtp = otp;
    this.showTestOtpBanner = true;
    const digits = otp.split('');
    digits.forEach((d: string, i: number) => {
      if (i < 6) this.otpDigits[i] = d;
    });
    this.cdr.detectChanges();
  }

  languages = ['English (India)', 'Tamil (தமிழ்)', 'Hindi (हिंदी)', 'Telugu (తెలుగు)', 'Kannada (ಕನ್ನಡ)'];

  onPhoneInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.phoneNumber = input.value.replace(/[^0-9]/g, '').slice(0, 10);
    input.value = this.phoneNumber;
    this.errorMessage = '';
  }

  goToTerms(e?: Event): void {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    this.router.navigate(['/terms']);
  }

  goToPrivacy(e?: Event): void {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    this.router.navigate(['/privacy']);
  }

  submitPhone(): void {
    if (this.loading) return;
    if (this.phoneNumber.length !== 10) {
      this.errorMessage = 'Please enter a valid 10-digit mobile number.';
      return;
    }
    this.loading = true;
    this.errorMessage = '';

    this.otpDigits.fill('');
    this.authService.sendOtp(this.phoneNumber).subscribe({
      next: (res: any) => {
        this.loading = false;
        this.step = 'otp';
        this.startResendTimer();
        if (res?.data?.testOtp) {
          this.handleIncomingOtp(res.data.testOtp);
        }
        this.cdr.markForCheck();
      },
      error: (err) => {
        this.loading = false;
        this.errorMessage = err.status === 503
          ? 'We couldn’t send a code. Please try again later or contact support.'
          : err?.error?.message || 'Unable to send a code. Please check your mobile number and try again.';
        this.cdr.markForCheck();
      }
    });
  }

  startResendTimer(): void {
    this.clearTimer();
    this.resendTimer = 30;
    this.timerInterval = setInterval(() => {
      if (this.resendTimer > 0) {
        this.resendTimer--;
      }
      if (this.resendTimer <= 0) {
        this.clearTimer();
      }
      this.cdr.detectChanges();
    }, 1000);
  }

  clearTimer(): void {
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
      this.timerInterval = null;
    }
  }

  onOtpInput(event: Event, index: number): void {
    const input = event.target as HTMLInputElement;
    const clean = input.value.replace(/[^0-9]/g, '');
    
    // Handle paste or auto-fill of multiple digits
    if (clean.length > 1) {
      input.value = clean[0];
      const digits = clean.slice(0, 6).split('');
      digits.forEach((d, i) => {
        if (i < 6) this.otpDigits[i] = d;
      });
      this.errorMessage = '';
      return;
    }

    this.otpDigits[index] = clean;
    input.value = clean;
    this.errorMessage = '';

    if (clean && index < 5) {
      const nextInput = input.nextElementSibling as HTMLInputElement;
      if (nextInput) nextInput.focus();
    }
  }

  onOtpKeyDown(event: KeyboardEvent, index: number): void {
    const input = event.target as HTMLInputElement;
    if (event.key === 'Backspace' && index > 0 && !input.value) {
      const prevInput = input.previousElementSibling as HTMLInputElement;
      if (prevInput) prevInput.focus();
    }
  }

  onOtpPaste(event: ClipboardEvent): void {
    event.preventDefault();
    const pastedText = event.clipboardData?.getData('text') || '';
    const digits = pastedText.replace(/[^0-9]/g, '').slice(0, 6).split('');
    digits.forEach((digit, i) => {
      if (i < 6) {
        this.otpDigits[i] = digit;
      }
    });
    this.errorMessage = '';
    if (this.isOtpComplete) {
      this.submitOtp();
    }
  }

  get isOtpComplete(): boolean {
    return this.otpDigits.every(d => d.trim().length === 1);
  }

  submitOtp(): void {
    const otpCode = this.otpDigits.join('');
    if (otpCode.length !== 6) return;

    this.loading = true;
    this.errorMessage = '';

    this.authService.loginWithOtp(this.phoneNumber, otpCode).subscribe({
      next: (res: any) => {
        this.loading = false;
        const data = res?.data || res;
        if (!data?.accessToken || !data.user?.id) {
          this.errorMessage = 'Unable to sign in. Please try again.';
        } else if (data.isNewUser || this.authService.needsRegistration(data.user)) {
          this.openRegistration(data.user);
        } else {
          this.router.navigate(['/home']);
        }
        this.cdr.markForCheck();
      },
      error: (err) => {
        this.loading = false;
        this.errorMessage = err?.error?.message || 'Invalid OTP. Please check and try again.';
        this.cdr.detectChanges();
      }
    });
  }

  private openRegistration(user: any): void {
    this.clearTimer();
    this.profileData.fullName = this.authService.hasProfileName(user.fullName) ? user.fullName : '';
    this.profileData.email = user.email || '';
    this.step = 'profile';
  }

  emailError = '';

  validateProfileEmail(value: string): void {
    this.emailError = !value.trim() ? 'Email address is required.'
      : validEmail(value) ? '' : 'Enter a valid email address, such as name@example.com.';
  }

  submitProfile(): void {
    if (this.loading) return;
    this.errorMessage = '';
    this.profileData.fullName = this.profileData.fullName.trim();
    this.profileData.email = (this.profileData.email || '').trim();
    this.validateProfileEmail(this.profileData.email);
    if (this.emailError) return;
    if (!this.profileData.fullName) {
      this.errorMessage = 'Please enter your full name.';
      return;
    }

    this.loading = true;
    const payload = {
      phone: this.phoneNumber,
      fullName: this.profileData.fullName,
      email: this.profileData.email,
      city: this.profileData.city,
      language: this.profileData.language,
      referralCode: this.profileData.referralCode
    };

    this.authService.registerCustomerProfile(payload).subscribe({
      next: (res: any) => {
        this.loading = false;
        if (res?.success && res.data?.fullName && res.data.email) {
          localStorage.setItem('customer_user_info', JSON.stringify({
            ...this.authService.getUser(), ...payload, fullName: res.data.fullName, email: res.data.email
          }));
          this.step = 'success';
        } else {
          this.errorMessage = 'Could not save your profile. Please try again.';
        }
        this.cdr.markForCheck();
      },
      error: (err) => {
        this.loading = false;
        if (err.status === 409) this.emailError = 'This email is already in use.';
        else this.errorMessage = 'Could not save your profile. Please try again.';
        this.cdr.markForCheck();
      }
    });
  }

  finishAuth(): void {
    this.router.navigate(['/home']);
  }

  goBack(): void {
    if (this.step === 'otp') this.step = 'phone';
    else if (this.step === 'profile') {
      this.authService.clearSession();
      this.step = 'phone';
      this.errorMessage = '';
    }
  }
}
