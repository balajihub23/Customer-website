import { BookingAlertsService } from './core/services/booking-alerts.service';
import { WebSocketService } from './core/services/websocket.service';
import { CustomerService } from './core/services/customer.service';
import { AuthService } from './core/services/auth.service';
import { effect } from '@angular/core';
import { Component, OnInit, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { GlobalAutoTranslateService } from './plugins/language-plugin';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet],
  templateUrl: './app.component.html',
  styleUrl: './app.component.scss'
})
export class AppComponent implements OnInit {
  title = 'customerWebsite';
  private globalAutoTranslate = inject(GlobalAutoTranslateService);

  alerts = inject(BookingAlertsService);
  private ws = inject(WebSocketService);
  private auth = inject(AuthService);
  private customer = inject(CustomerService);

  constructor() {
    let connected = false;
    effect(() => {
      const id = this.alerts.account();
      if (id) this.ws.connect(id);
      else if (connected) this.ws.disconnect();
      connected = !!id;
    });
  }

  ngOnInit(): void {
    const token = this.auth.getToken();
    const user = this.auth.getUser();
    if (token) {
      this.customer.getProfile().subscribe({
        next: res => {
          if (res.data?.id && token === this.auth.getToken()) {
            if (user?.id === res.data.id) this.alerts.session(user.id);
            else this.auth.setSession(token, undefined, { id: res.data.id, fullName: res.data.fullName, email: res.data.email, phone: res.data.phone });
          }
        },
        error: () => {}
      });
    }
    this.ws.bookingEvents$.subscribe(event => {
      this.alerts.notify(event.eventType as Parameters<BookingAlertsService['notify']>[0], event.bookingId, event.payload?.amount);
    });
    this.globalAutoTranslate.startGlobalAutoTranslate();
  }
}
