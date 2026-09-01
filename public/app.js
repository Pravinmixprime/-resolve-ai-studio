// Resolve — shared across every page. Handles: checking whether someone's
// logged in, rendering the right thing in the header nav, logging out, and
// gating pages that require a session (profile/settings/history).

const Resolve = (function(){
  let currentUser = null;
  let drawerBuilt = false;

  async function fetchMe(){
    try {
      const res = await fetch('/api/auth/me');
      if (!res.ok) { currentUser = null; return null; }
      const data = await res.json();
      currentUser = data.user;
      return currentUser;
    } catch {
      currentUser = null;
      return null;
    }
  }

  function initials(name){
    return (name || '?').trim().split(/\s+/).slice(0,2).map(w => w[0]?.toUpperCase() || '').join('');
  }

  // The account menu is a slide-in side panel, built once and appended
  // directly to <body> — deliberately NOT nested inside the header/nav. That
  // keeps it completely outside the page's own layout and stacking context,
  // so nothing on the page (headlines, canvases, future edits) can ever
  // overlap or get overlapped by it again. It's built once and just shown
  // or hidden after that.
  function buildDrawer(){
    if (drawerBuilt) return;
    drawerBuilt = true;
    const wrapper = document.createElement('div');
    wrapper.innerHTML = `
      <div class="side-drawer-backdrop" id="drawerBackdrop"></div>
      <aside class="side-drawer" id="sideDrawer" aria-label="Account menu">
        <div class="side-drawer-head">
          <div class="avatar" id="drawerAvatar" style="cursor:default;"></div>
          <div style="min-width:0;">
            <div id="drawerName" style="font-family:'Fraunces', serif; font-size:15px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;"></div>
            <div id="drawerEmail" style="font-size:12px; color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;"></div>
          </div>
          <button class="side-drawer-close" id="drawerClose" aria-label="Close menu">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
        <div id="drawerCredits" style="display:flex; align-items:center; justify-content:space-between; background:var(--bg-alt); border:1px solid var(--card-border); border-radius:9px; padding:10px 12px; margin-bottom:14px; font-family:'JetBrains Mono', monospace; font-size:12.5px;">
          <span style="color:var(--muted);">credits</span>
          <span id="drawerCreditsValue" style="color:var(--amber); font-weight:600;">—</span>
        </div>
        <nav class="side-drawer-nav">
          <a href="/profile.html">Profile</a>
          <a href="/history.html">History</a>
          <a href="/team.html">Team</a>
          <a href="/refer.html">Refer &amp; Earn</a>
          <a href="/settings.html">Settings</a>
          <a href="/pricing.html">Pricing</a>
        </nav>
        <button class="btn btn-ghost btn-block" id="drawerLogout" style="margin-top:auto;">Sign out</button>
      </aside>`;
    document.body.appendChild(wrapper);

    const backdrop = document.getElementById('drawerBackdrop');
    const drawer = document.getElementById('sideDrawer');
    const close = () => { backdrop.classList.remove('open'); drawer.classList.remove('open'); };
    backdrop.addEventListener('click', close);
    document.getElementById('drawerClose').addEventListener('click', close);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    document.getElementById('drawerLogout').addEventListener('click', async () => {
      await fetch('/api/auth/logout', { method: 'POST' });
      window.location.href = '/';
    });
  }

  function openDrawer(){
    document.getElementById('drawerBackdrop').classList.add('open');
    document.getElementById('sideDrawer').classList.add('open');
  }

  // Renders either "Sign in / Sign up" links or just the avatar button (the
  // trigger) into whatever element has id="navAuth" on the page. The full
  // menu itself lives in the body-level drawer above, not here.
  function renderNav(user){
    const el = document.getElementById('navAuth');
    if (!el) return;
    if (!user){
      el.innerHTML = `
        <a href="/login.html" style="color:var(--muted);">Sign in</a>
        <a href="/signup.html" class="btn btn-primary" style="padding:9px 16px;font-size:13.5px;">Sign up</a>`;
      return;
    }
    buildDrawer();
    document.getElementById('drawerAvatar').textContent = initials(user.name);
    document.getElementById('drawerName').textContent = user.name;
    document.getElementById('drawerEmail').textContent = user.email;
    document.getElementById('drawerCreditsValue').textContent = (user.credits ?? 0).toLocaleString();
    el.innerHTML = `<button class="avatar" id="avatarBtn" aria-label="Open account menu">${initials(user.name)}</button>`;
    document.getElementById('avatarBtn').addEventListener('click', openDrawer);
  }

  // Call on every page to populate the nav.
  async function initNav(){
    const user = await fetchMe();
    renderNav(user);
    return user;
  }

  // Call on pages that require a login (profile/settings/history). Redirects
  // to login.html (with a return path) if nobody's signed in.
  async function requireAuth(){
    const user = await fetchMe();
    if (!user){
      const next = encodeURIComponent(window.location.pathname);
      window.location.href = `/login.html?next=${next}`;
      return null;
    }
    renderNav(user);
    return user;
  }

  function getUser(){ return currentUser; }

  // Creates (or reuses) a public share link for one generation. Throws with
  // a readable message on failure — callers show it directly.
  async function shareGeneration(generationId){
    const res = await fetch(`/api/share/${generationId}`, { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not create a share link.');
    return data.link;
  }

  async function copyToClipboard(text){
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  return { initNav, requireAuth, getUser, initials, shareGeneration, copyToClipboard };
})();
