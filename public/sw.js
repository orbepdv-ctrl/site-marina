// recebe os avisos da Área da Marina
self.addEventListener("push", (e) => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch (x) {}
  e.waitUntil(self.registration.showNotification(d.title || "Marina Lash Designer", {
    body: d.body || "", icon: "/img/icon-192.png", badge: "/img/icon-192.png", data: { url: d.url || "/?admin=1" },
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(clients.openWindow(e.notification.data.url));
});
