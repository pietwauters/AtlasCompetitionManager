'use strict';
// On every page behind the login: when the session has ended, go to the login instead of
// showing empty lists, and come back here afterwards.
(function () {
  const plainFetch = window.fetch.bind(window);
  function toLogin() {
    location.replace('/login.html?next=' + encodeURIComponent(location.pathname + location.search));
  }

  window.fetch = async function (...args) {
    const res = await plainFetch(...args);
    if (res.status === 401 && !new URL(res.url).pathname.startsWith('/api/auth/')) toLogin();
    return res;
  };

  // Live updates don't notice it, so ask now and then.
  setInterval(async () => {
    const me = await plainFetch('/api/auth/me').then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (me && !me.authenticated) toLogin();
  }, 60000);
})();
