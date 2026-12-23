self.addEventListener('push', (event) => {
  const item = event.data?.json();
  if (!Number.isSafeInteger(item?.documentId) || item.documentId < 1) return;
  event.waitUntil(self.registration.showNotification('Регламент', {
    body: 'Специалист оценил стоимость внедрения.',
    tag: 'implementation-review-' + item.notificationId,
    data: { documentId: item.documentId },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const id = event.notification.data?.documentId;
  if (Number.isSafeInteger(id) && id > 0) event.waitUntil(self.clients.openWindow('/?document=' + id));
});
