import { validEmail } from '../../core/email-validation';
import { Component, inject, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';
import { CustomerService } from '../../core/services/customer.service';
import { WebSocketService } from '../../core/services/websocket.service';
import { OnInit, OnDestroy } from '@angular/core';
import { Subscription } from 'rxjs';

@Component({
  selector: 'app-auth',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule],
  templateUrl: './auth.component.html',
  styleUrl: './auth.component.scss'
})
export class AuthComponent implements OnInit, OnDestroy {
  private webSocketService = inject(WebSocketService);
  private otpSubscription: Subscription | null = null;
  testOtp: string = '';
  showTestOtpBanner: boolean = false;
  private authService = inject(AuthService);
  private customerService = inject(CustomerService);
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

  cities = ['Chennai', 'Coimbatore', 'Madurai', 'Salem', 'Trichy', 'Bengaluru', 'Hyderabad'];
  ngOnInit(): void {
    this.webSocketService.connect();
    this.otpSubscription = this.webSocketService.authOtp$.subscribe(event => {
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
    if (this.phoneNumber.length !== 10) {
      this.errorMessage = 'Please enter a valid 10-digit mobile number.';
      return;
    }
    this.loading = true;
    this.errorMessage = '';

    this.authService.sendOtp(this.phoneNumber).subscribe({
      next: (res: any) => {
        this.loading = false;
        this.step = 'otp';
        this.startResendTimer();
        if (res?.data?.testOtp) {
          this.handleIncomingOtp(res.data.testOtp);
        }
      },
      error: (err) => {
        this.loading = false;
        this.errorMessage = err?.error?.message || 'Failed to send SMS OTP. Please check your mobile number and try again.';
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
        const token = res?.accessToken || res?.data?.accessToken || res?.token || 'mock-jwt-token';
        localStorage.setItem('customer_access_token', token);

        // Check backend profile data or isNewUser flag to distinguish registered vs new user
        const isNewUser = res?.data?.isNewUser || res?.isNewUser;
        const msg = (res?.message || '').toLowerCase();

        if (isNewUser || msg.includes('incomplete') || msg.includes('registration')) {
          this.step = 'profile';
        } else {
          // Verify customer profile via getProfile
          this.customerService.getProfile().subscribe({
            next: (profileRes: any) => {
              const pData = profileRes?.data || profileRes;
              if (pData && pData.fullName && pData.fullName !== 'User') {
                // Already registered user -> Go directly to Home!
                this.router.navigate(['/home']);
              } else {
                // New user needing profile creation
                this.step = 'profile';
              }
            },
            error: () => {
              // Direct to home if token is valid
              this.router.navigate(['/home']);
            }
          });
        }
      },
      error: (err) => {
        this.loading = false;
        this.errorMessage = err?.error?.message || 'Invalid OTP. Please check and try again.';
        this.cdr.detectChanges();
      }
    });
  }

  submitProfile(): void {
    this.profileData.email = (this.profileData.email || '').trim();
    if (this.profileData.email && !validEmail(this.profileData.email)) {
      this.errorMessage = 'Enter a valid email address, such as name@example.com.';
      return;
    }
    if (!this.profileData.fullName || !this.profileData.email) {
      this.errorMessage = 'Please fill out Full Name and Email Address';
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
      next: () => {
        this.loading = false;
        localStorage.setItem('customer_user_info', JSON.stringify({ ...this.authService.getUser(), ...payload }));
        this.step = 'success';
      },
      error: () => {
        this.loading = false;
        localStorage.setItem('customer_user_info', JSON.stringify({ ...this.authService.getUser(), ...payload }));
        this.step = 'success';
      }
    });
  }

  finishAuth(): void {
    this.router.navigate(['/home']);
  }

  goBack(): void {
    if (this.step === 'otp') this.step = 'phone';
    else if (this.step === 'profile') this.step = 'otp';
  }
}
