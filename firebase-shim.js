// Firebase adapter: gives the app the same claude.use("db") / claude.use("user")
// interface it used when hosted on Claude, backed by Firestore + Google sign-in.
(function () {
  const cfg = window.FIREBASE_CONFIG;
  if (!cfg || !cfg.apiKey || cfg.apiKey.startsWith("PASTE")) {
    console.warn("Firebase config missing – running in device-only mode.");
    return;
  }
  firebase.initializeApp(cfg);
  const auth = firebase.auth();
  const fs = firebase.firestore();
  fs.enablePersistence({ synchronizeTabs: true }).catch(() => {});

  // Sign-in gate
  const gate = document.createElement("div");
  gate.id = "authGate";
  gate.innerHTML =
    '<div class="ag-card"><h2>Stay Hard</h2><p>Sign in to sync your data across devices.</p>' +
    '<button id="agBtn" class="primary">Sign in with Google</button><p id="agErr"></p></div>';
  const css = document.createElement("style");
  css.textContent =
    "#authGate{position:fixed;inset:0;z-index:50;display:none;align-items:center;justify-content:center;background:var(--bg)}" +
    "#authGate.on{display:flex}.ag-card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px;text-align:center;max-width:340px}" +
    ".ag-card h2{margin:0 0 6px}.ag-card p{color:var(--muted)}#agErr{color:#dc2626;font-size:13px}" +
    "#signOut{font-size:12px;min-height:28px;padding:3px 9px;margin-left:8px}";
  document.head.appendChild(css);
  document.addEventListener("DOMContentLoaded", () => {
    document.body.appendChild(gate);
    document.getElementById("agBtn").onclick = async () => {
      const p = new firebase.auth.GoogleAuthProvider();
      try { await auth.signInWithPopup(p); }
      catch (e) {
        if (e && /popup/.test(e.code || "")) auth.signInWithRedirect(p);
        else document.getElementById("agErr").textContent = (e && e.message) || "Sign-in failed";
      }
    };
  });

  const userReady = new Promise(resolve => {
    auth.getRedirectResult().catch(() => {});
    let first = true;
    auth.onAuthStateChanged(u => {
      if (u) {
        gate.classList.remove("on");
        if (first) { first = false; resolve(u); } else location.reload();
        const meta = document.querySelector(".meta");
        if (meta && !document.getElementById("signOut")) {
          const b = document.createElement("button");
          b.id = "signOut"; b.textContent = "Sign out"; b.title = u.email || "";
          b.onclick = () => auth.signOut().then(() => location.reload());
          meta.appendChild(b);
        }
      } else {
        const show = () => gate.classList.add("on");
        document.body ? show() : document.addEventListener("DOMContentLoaded", show);
      }
    });
  });

  // Firestore wrapper matching the API the app expects
  function wrapCol(ref) {
    return {
      doc(id) {
        const d = ref.doc(id);
        return {
          onSnapshot: (cb, err) => d.onSnapshot({ includeMetadataChanges: true }, cb, err),
          set: body => d.set(body),
          get: () => d.get()
        };
      },
      get: () => ref.get()
    };
  }

  window.claude = {
    async use(name) {
      if (name === "db") { await userReady; return { collection: p => wrapCol(fs.collection(p)) }; }
      if (name === "user") { const u = await userReady; return { id: async () => u.uid }; }
      return null;
    }
  };
})();
