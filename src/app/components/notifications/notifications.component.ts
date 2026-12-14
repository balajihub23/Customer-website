import { Component, inject } from '@angular/core';
import { CommonModule, Location } from '@angular/common';
import { RouterModule, Router } from '@angular/router';
import { NotificationService, AppNotification } from '../../core/services/notification.service';
import { BottomNavComponent } from '../../shared/components/bottom-nav/bottom-nav.component';
import { ThemeService } from '../../core/services/theme.service';

@Component({
  selector: 'app-notifications',
  standalone: true,
  imports: [CommonModule, RouterModule, BottomNavComponent],
  templateUrl: './notifications.component.html',
  styleUrl: './notifications.component.scss'
})
export class NotificationsComponent {
  notificationService = inject(NotificationService);
  router = inject(Router);
  location = inject(Location);
  public themeService = inject(ThemeService);

  goBack(): void {
    if (window.history.length > 1) {
      this.location.back();
    } else {
      this.router.navigate(['/home']);
    }
  }

  markAllAsRead(): void {
    this.notificationService.markAllAsRead();
  }

  onNotificationTap(notif: AppNotification): void {
    if (notif.isUnread) {
      this.notificationService.toggleReadStatus(notif.id);
    }
    const t = (notif.type || '').toLowerCase();
    const msg = (notif.message || notif.title || '').toLowerCase();
    const bookingId = (notif as any).bookingId || (notif as any).referenceId;

    if (t === 'confirmed' || t.includes('booking') || t.includes('ride') || msg.includes('booking') || msg.includes('ride')) {
      if (bookingId) {
        this.router.navigate(['/bookings'], { queryParams: { activeId: bookingId } });
      } else {
        this.router.navigate(['/bookings']);
      }
    } else if (t === 'offer' || t.includes('promo')) {
      this.router.navigate(['/booking']);
    } else if (t.includes('track') || msg.includes('driver') || msg.includes('arrived')) {
      this.router.navigate(['/track']);
    } else if (t.includes('support') || t.includes('ticket')) {
      this.router.navigate(['/support']);
    } else if (t.includes('payment') || t.includes('invoice')) {
      this.router.navigate(['/bookings'], { queryParams: { tab: 'Completed' } });
    } else {
      this.router.navigate(['/bookings']);
    }
  }
}
