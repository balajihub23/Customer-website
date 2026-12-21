self.addEventListener('notificationclick', event => {
  const data = event.notification.data?.FCM_MSG?.data || event.notification.data;
  const id = Number(data?.bookingId);
  if (!Number.isSafeInteger(id) || !['NEW_BOOKING_OFFER', 'BOOKING_ASSIGNED', 'DRIVER_ASSIGNED','TIP_REQUESTED','TIP_APPROVED','TIP_DECLINED','NO_DRIVER_AVAILABLE','OFFER_REJECTED'].includes(data?.type)) return;
  event.stopImmediatePropagation();
  event.notification.close();
  const url = '/track?bookingId=' + id;
  event.waitUntil(self.clients.openWindow(url));
});

importScripts('https://www.gstatic.com/firebasejs/9.23.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/9.23.0/firebase-messaging-compat.js');

firebase.initializeApp({
  "apiKey": "AIzaSyAkQ6ZcQwz6kV0MiTo3WFUn5DEPu7WE6HM",
  "authDomain": "rentron-d43bf.firebaseapp.com",
  "projectId": "rentron-d43bf",
  "storageBucket": "rentron-d43bf.firebasestorage.app",
  "messagingSenderId": "186527279539",
  "appId": "1:186527279539:web:b96e9a44ce5b8e748243c6",
  "measurementId": "G-65H0KVE1NY"
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  // Firebase already displays messages with a notification payload.
  if (payload.notification) return;
  const notificationTitle = payload.notification?.title || payload.data?.title || 'Rentron Alert';
  const notificationOptions = {
    body: payload.notification?.body || payload.data?.body || 'You have a new update.',
    icon: '/favicon.ico',
    badge: '/favicon.ico',
    silent: false,
    data: payload.data
  };

  return self.registration.showNotification(notificationTitle, notificationOptions);
});
