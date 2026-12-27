/**
 * TrackerPro AI Chat - lightweight website embed (no DevExtreme).
 * Calm Field-Service Engineering (Gemini aesthetic). No purple glow.
 *
 * Usage:
 *   <script
 *     src="tp-chat-widget.js"
 *     data-api-base="https://chat.trackerpro.co.uk"
 *     data-site-key="YourCompany|tp-sample-widget-key"
 *     data-title="Chat with us"></script>
 */
(function (window, document) {
  "use strict";

  function findWidgetScript() {
    var current = document.currentScript;
    if (current && current.src && /tp-chat-widget(\.min)?\.js/i.test(current.src)) return current;
    var nodes = document.querySelectorAll('script[src*="tp-chat-widget"]');
    if (nodes.length) return nodes[nodes.length - 1];
    var scripts = document.getElementsByTagName("script");
    return scripts.length ? scripts[scripts.length - 1] : current;
  }

  var SCRIPT = findWidgetScript();

  var scriptBase = "";
  if (SCRIPT && SCRIPT.src) {
    scriptBase = SCRIPT.src.substring(0, SCRIPT.src.lastIndexOf("/") + 1);
  }

  var cfg = {
    apiBase: (SCRIPT && SCRIPT.getAttribute("data-api-base")) || "https://chat.trackerpro.co.uk",
    siteKey: (SCRIPT && SCRIPT.getAttribute("data-site-key")) || "",
    title: (SCRIPT && SCRIPT.getAttribute("data-title")) || "Chat with Alex",
    visitorName: (SCRIPT && SCRIPT.getAttribute("data-visitor-name")) || "",
    visitorEmail: (SCRIPT && SCRIPT.getAttribute("data-visitor-email")) || "",
    visitorPhone: (SCRIPT && SCRIPT.getAttribute("data-visitor-phone")) || "",
    primaryColor: SCRIPT && SCRIPT.getAttribute("data-primary-color"),
    accentColor: SCRIPT && SCRIPT.getAttribute("data-accent-color"),
    logoUrl: SCRIPT && SCRIPT.getAttribute("data-logo-url"),
    embedLogoUrl: SCRIPT && SCRIPT.getAttribute("data-logo-url"),
    assistantName: "Alex",
    launcherText: (SCRIPT && SCRIPT.getAttribute("data-title")) || "Chat with us",
    welcomeMessage: "Hi, I'm Alex, your AI assistant. I can help with quotations, service visits, ongoing jobs and general enquiries. How can I help you today?",
    position: "bottom-right",
    avatarMode: "default",
    showNextVisit: true,
    showOpenJobs: true,
    showEnquire: true,
    showQuote: true,
    showHumanHandoff: true
  };

  cfg.apiBase = String(cfg.apiBase).replace(/\/+$/, "");

  var state = {
    token: null,
    chatSessionId: null,
    hubPath: "/deskline",
    open: false,
    busy: false,
    pendingAttachments: [],
    hub: null,
    streamBuffers: {},
    typingTimer: null,
    pollTimer: null,
    renderedIds: {},
    preChatDone: false,
    emailVerified: false,
    identityBound: false,
    welcomeShown: false,
    otpSent: false,
    activeFormModule: null,
    activeFormVersion: 1,
    connState: "disconnected", // connecting, connected, reconnecting, disconnected, polling
    isAgentHandling: false,
    liveStopped: false,
    expiresUtc: null,
    signalRWait: 0,
    refreshingSession: null
  };

  var STORAGE_KEY = "tpAiChatWidget." + (cfg.siteKey || "default");

  function readJwtExpMs(token) {
    try {
      var parts = String(token || "").split(".");
      if (parts.length < 2) return 0;
      var b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      while (b64.length % 4) b64 += "=";
      var payload = JSON.parse(atob(b64));
      return payload && payload.exp ? payload.exp * 1000 : 0;
    } catch (e) {
      return 0;
    }
  }

  function tokenExpired(token, expiresUtc) {
    var exp = 0;
    if (expiresUtc) {
      var parsed = new Date(expiresUtc).getTime();
      if (isFinite(parsed)) exp = parsed;
    }
    if (!exp) exp = readJwtExpMs(token);
    return !!(exp && exp < Date.now() + 60000);
  }

  function isAuthError(message) {
    var text = String(message || "").toLowerCase();
    return text.indexOf("bearer token") >= 0 || text.indexOf("unauthorized") >= 0;
  }

  function loadPersistedSession() {
    try {
      var raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      var saved = JSON.parse(raw);
      if (!saved || !saved.token || !saved.chatSessionId) return;
      if (tokenExpired(saved.token, saved.expiresUtc)) return;
      state.token = saved.token;
      state.chatSessionId = saved.chatSessionId;
      state.hubPath = saved.hubPath || "/deskline";
      state.expiresUtc = saved.expiresUtc || null;
      state.preChatDone = true;
      state.emailVerified = !!saved.emailVerified;
      state.identityBound = !!saved.identityBound;
      if (saved.visitorName) cfg.visitorName = saved.visitorName;
      if (saved.visitorEmail) cfg.visitorEmail = saved.visitorEmail;
      if (saved.visitorPhone) cfg.visitorPhone = saved.visitorPhone;
    } catch (e) { /* ignore */ }
  }

  function persistSession(data) {
    try {
      var expiresUtc = data && (data.expiresUtc || data.ExpiresUtc) || state.expiresUtc || null;
      state.expiresUtc = expiresUtc;
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
        token: state.token,
        chatSessionId: state.chatSessionId,
        hubPath: state.hubPath,
        expiresUtc: expiresUtc,
        visitorName: cfg.visitorName || "",
        visitorEmail: cfg.visitorEmail || "",
        visitorPhone: cfg.visitorPhone || "",
        emailVerified: !!state.emailVerified,
        identityBound: !!state.identityBound
      }));
    } catch (e) { /* ignore */ }
  }

  function clearPersistedSession() {
    try { sessionStorage.removeItem(STORAGE_KEY); } catch (e) { /* ignore */ }
  }

  loadPersistedSession();

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function escapeHtml(text) {
    return String(text == null ? "" : text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderMarkdown(text) {
    var html = escapeHtml(text || "");
    // Code blocks
    html = html.replace(/```([\s\S]*?)```/g, function (_, code) {
      return '<pre class="tp-md-code"><code>' + code + '</code></pre>';
    });
    // Inline code
    html = html.replace(/`([^`]+)`/g, '<code class="tp-md-inline">$1</code>');
    // Bold & italic
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');
    // Links
    html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    // Bullet lists
    html = html.replace(/(?:^|\n)[-\*] (.+)/g, '<br>&bull; $1');
    html = html.replace(/\n/g, "<br>");
    return html;
  }

  function injectStylesheet() {
    if (document.getElementById("tp-chat-ui-styles")) return;
    var link = document.createElement("link");
    link.id = "tp-chat-ui-styles";
    link.rel = "stylesheet";
    link.href = (scriptBase || "") + "tp-chat-ui.css?v=" + Date.now();
    document.head.appendChild(link);

    // Dynamic tenant theming overrides
    applyThemeColors();
  }

  function applyThemeColors() {
    var customStyle = document.getElementById("tp-chat-tenant-styles");
    if (!customStyle) {
      customStyle = document.createElement("style");
      customStyle.id = "tp-chat-tenant-styles";
      document.head.appendChild(customStyle);
    }
    var cssRules = ":root { --tp-chat-primary: " + (cfg.primaryColor || "#103d54") + ";";
    if (cfg.accentColor) cssRules += " --tp-chat-accent: " + cfg.accentColor + ";";
    cssRules += " }";
    customStyle.textContent = cssRules;
  }

  function assistantLabel() {
    return (cfg.assistantName || "Alex").trim() || "Alex";
  }

  function defaultTiaIcon() {
    return '<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="15" fill="none" stroke="currentColor" stroke-width="1.5"/><path fill="currentColor" d="M10 12.5c0-1.4 1.1-2.5 2.5-2.5h7c1.4 0 2.5 1.1 2.5 2.5v5c0 1.4-1.1 2.5-2.5 2.5H15l-3.2 2.4c-.4.3-.8 0-.8-.4V20c-1.1-.3-1.9-1.3-1.9-2.5v-5z"/></svg>';
  }

  function brandingAvatarUrl(path) {
    if (!path) return "";
    var full = path.indexOf("http") === 0 ? path : (cfg.apiBase + "/svc/c8q3/" + String(path).replace(/^\//, ""));
    var origin = window.location.origin || "";
    return full + (full.indexOf("?") >= 0 ? "&" : "?") + "origin=" + encodeURIComponent(origin) + "&t=" + Date.now();
  }

  function applyBranding(data) {
    if (!data) return;
    var name = data.assistantName || data.AssistantName;
    var header = data.header || data.Header;
    var welcome = data.welcomeMessage || data.WelcomeMessage;
    var launcher = data.launcherText || data.LauncherText;
    var primary = data.primaryColor || data.PrimaryColor;
    var accent = data.accentColor || data.AccentColor;
    var position = data.position || data.Position;
    var avatarMode = data.avatarMode || data.AvatarMode;
    var avatarUrl = data.avatarUrl || data.AvatarUrl;
    if (name) cfg.assistantName = name;
    if (header) cfg.title = header;
    if (welcome) cfg.welcomeMessage = welcome;
    if (launcher) cfg.launcherText = launcher;
    if (primary) cfg.primaryColor = primary;
    if (accent) cfg.accentColor = accent;
    if (position) cfg.position = position;
    if (avatarMode) cfg.avatarMode = avatarMode;
    if (avatarUrl) cfg.logoUrl = brandingAvatarUrl(avatarUrl);
    else if (avatarMode === "default") cfg.logoUrl = cfg.embedLogoUrl || "";
    if (data.showNextVisit === false || data.ShowNextVisit === false) cfg.showNextVisit = false;
    else if (data.showNextVisit === true || data.ShowNextVisit === true) cfg.showNextVisit = true;
    if (data.showOpenJobs === false || data.ShowOpenJobs === false) cfg.showOpenJobs = false;
    else if (data.showOpenJobs === true || data.ShowOpenJobs === true) cfg.showOpenJobs = true;
    if (data.showEnquire === false || data.ShowEnquire === false) cfg.showEnquire = false;
    else if (data.showEnquire === true || data.ShowEnquire === true) cfg.showEnquire = true;
    if (data.showQuote === false || data.ShowQuote === false) cfg.showQuote = false;
    else if (data.showQuote === true || data.ShowQuote === true) cfg.showQuote = true;
    if (data.showHumanHandoff === false || data.ShowHumanHandoff === false) cfg.showHumanHandoff = false;
    else if (data.showHumanHandoff === true || data.ShowHumanHandoff === true) cfg.showHumanHandoff = true;
    applyThemeColors();
    refreshBrandedUi();
  }

  function fetchBranding() {
    if (!cfg.siteKey) return Promise.resolve();
    return postJson("/svc/c8q3/widget/branding", {
      siteKey: cfg.siteKey,
      origin: window.location.origin || "*"
    }).then(applyBranding).catch(function () { /* keep defaults / embed attributes */ });
  }

  function refreshBrandedUi() {
    var launcher = document.getElementById("tp-chat-launcher");
    var panel = document.getElementById("tp-chat-panel");
    var title = document.getElementById("tp-chat-header-title");
    var avatar = document.getElementById("tp-chat-header-avatar");
    var launcherLabel = document.getElementById("tp-chat-launcher-label");
    var humanBtn = document.getElementById("tp-chat-header-escalate");
    var left = cfg.position === "bottom-left";
    if (launcher) launcher.classList.toggle("tp-pos-left", left);
    if (panel) panel.classList.toggle("tp-pos-left", left);
    if (title) title.textContent = cfg.title || ("Chat with " + assistantLabel());
    if (launcherLabel) launcherLabel.textContent = cfg.launcherText || "Chat with us";
    if (avatar) {
      if (cfg.logoUrl) {
        avatar.innerHTML = '<img src="' + escapeHtml(cfg.logoUrl) + '" alt="" />';
        var img = avatar.querySelector("img");
        if (img) {
          img.addEventListener("error", function () {
            avatar.innerHTML = defaultTiaIcon();
          });
        }
      } else {
        avatar.innerHTML = defaultTiaIcon();
      }
    }
    if (humanBtn) humanBtn.style.display = cfg.showHumanHandoff ? "" : "none";
    var chips = document.getElementById("tp-chat-chips");
    if (chips) {
      var nodes = chips.querySelectorAll("[data-action-key]");
      for (var i = 0; i < nodes.length; i++) {
        var key = nodes[i].getAttribute("data-action-key");
        var show = true;
        if (key === "nextVisit") show = cfg.showNextVisit !== false;
        if (key === "openJobs") show = cfg.showOpenJobs !== false;
        if (key === "enquire") show = cfg.showEnquire !== false;
        if (key === "quote") show = cfg.showQuote !== false;
        if (key === "human") show = cfg.showHumanHandoff !== false;
        nodes[i].style.display = show ? "" : "none";
      }
    }
  }

  function hasVisitorIdentity() {
    var name = (cfg.visitorName || "").trim();
    var email = (cfg.visitorEmail || "").trim();
    return !!name && email.indexOf("@") > 0;
  }

  function setConnectionBanner(stateType, message) {
    state.connState = stateType;
    var banner = document.getElementById("tp-chat-conn-banner");
    var dot = document.getElementById("tp-chat-status-dot");
    var statusText = document.getElementById("tp-chat-header-status-text");
    if (!banner) return;

    banner.className = "";
    banner.innerHTML = "";

    if (stateType === "connected") {
      banner.style.display = "none";
      if (dot) dot.className = "tp-header-status-dot";
      if (statusText) statusText.textContent = state.isAgentHandling ? "Agent connected" : "Online · AI Assistant";
      return;
    }

    if (dot) dot.className = "tp-header-status-dot is-offline";

    if (stateType === "reconnecting") {
      banner.classList.add("is-reconnecting");
      banner.appendChild(el("div", "tp-banner-spinner"));
      banner.appendChild(el("span", null, message || "Reconnecting to live socket..."));
      if (statusText) statusText.textContent = "Reconnecting...";
    } else if (stateType === "polling") {
      banner.classList.add("is-polling");
      banner.appendChild(el("span", null, message || "Live socket offline. Checking for updates automatically."));
      if (statusText) statusText.textContent = "AI Assistant";
    } else if (stateType === "disconnected") {
      banner.classList.add("is-disconnected");
      banner.appendChild(el("span", null, message || "Connection lost."));
      var retryLink = el("span", "tp-banner-retry", "Retry");
      retryLink.addEventListener("click", function () {
        connectHub();
      });
      banner.appendChild(retryLink);
      if (statusText) statusText.textContent = "AI Assistant";
    }
  }

  function setPreChatVisible(show) {
    var panel = document.getElementById("tp-chat-panel");
    var pre = document.getElementById("tp-chat-prechat");
    if (!panel || !pre) return;
    if (show) {
      panel.classList.add("tp-prechat-open");
      panel.classList.remove("tp-identity-open");
      pre.classList.add("tp-show");
      setOtpVisible(false);
      setMatchVisible(false);
      var nameInput = document.getElementById("tp-prechat-name");
      if (nameInput) {
        nameInput.value = cfg.visitorName || "";
        setTimeout(function () { nameInput.focus(); }, 40);
      }
      var emailInput = document.getElementById("tp-prechat-email");
      if (emailInput) emailInput.value = cfg.visitorEmail || "";
      var phoneInput = document.getElementById("tp-prechat-phone");
      if (phoneInput) phoneInput.value = cfg.visitorPhone || "";
    } else {
      panel.classList.remove("tp-prechat-open");
      pre.classList.remove("tp-show");
    }
  }

  function setIdentityShellOpen(open) {
    var panel = document.getElementById("tp-chat-panel");
    if (!panel) return;
    if (open) panel.classList.add("tp-identity-open");
    else panel.classList.remove("tp-identity-open");
  }

  function setOtpVisible(show) {
    var otp = document.getElementById("tp-chat-otp");
    if (!otp) return;
    if (show) {
      setIdentityShellOpen(true);
      otp.classList.add("tp-show");
      var emailHint = document.getElementById("tp-otp-email-hint");
      if (emailHint) emailHint.textContent = cfg.visitorEmail || "";
      var codeInput = document.getElementById("tp-otp-code");
      if (codeInput) setTimeout(function () { codeInput.focus(); }, 40);
    } else {
      otp.classList.remove("tp-show");
    }
  }

  function setMatchVisible(show) {
    var match = document.getElementById("tp-chat-match");
    if (!match) return;
    if (show) {
      setIdentityShellOpen(true);
      match.classList.add("tp-show");
    } else {
      match.classList.remove("tp-show");
    }
  }

  function showPreChatError(msg) {
    var err = document.getElementById("tp-chat-prechat-error");
    if (!err) return;
    if (msg) {
      err.textContent = msg;
      err.classList.add("tp-show");
    } else {
      err.textContent = "";
      err.classList.remove("tp-show");
    }
  }

  function showOtpError(msg) {
    var err = document.getElementById("tp-chat-otp-error");
    if (!err) return;
    if (msg) {
      err.textContent = msg;
      err.classList.add("tp-show");
    } else {
      err.textContent = "";
      err.classList.remove("tp-show");
    }
  }

  function showMatchError(msg) {
    var err = document.getElementById("tp-chat-match-error");
    if (!err) return;
    if (msg) {
      err.textContent = msg;
      err.classList.add("tp-show");
    } else {
      err.textContent = "";
      err.classList.remove("tp-show");
    }
  }

  function finishIdentityUi() {
    setOtpVisible(false);
    setMatchVisible(false);
    setIdentityShellOpen(false);
    setPreChatVisible(false);
  }

  function applyHistoryMessages(history) {
    if (!history || !history.length) return;
    for (var i = 0; i < history.length; i++) {
      var m = history[i];
      var id = m.id || m.Id;
      if (id && state.renderedIds[id]) continue;
      if (id) state.renderedIds[id] = true;
      var sender = m.sender || m.Sender || "System";
      var text = m.text || m.Text || "";
      var cls = "tp-msg-system";
      if (/user/i.test(sender)) cls = "tp-msg-user";
      else if (/ai|assistant/i.test(sender)) cls = "tp-msg-ai";
      else if (/agent/i.test(sender)) cls = "tp-msg-agent";
      addMessage(sender, text, cls);
    }
  }

  function sendOtp() {
    showOtpError("");
    return postJson("/svc/c8q3/widget/otp/send", {
      chatSessionId: state.chatSessionId
    }, state.token).then(function (data) {
      state.otpSent = true;
      var ok = data && (data.ok === true || data.Ok === true);
      var msg = (data && (data.message || data.Message)) || "If we can send to that address, a code was sent.";
      var hint = document.getElementById("tp-otp-status");
      if (hint) hint.textContent = msg;
      var dev = data && (data.devCode || data.DevCode);
      if (dev) {
        var codeInput = document.getElementById("tp-otp-code");
        if (codeInput) codeInput.value = dev;
      }
      if (!ok) showOtpError(msg);
      return data;
    });
  }

  function applyVerifyResult(data) {
    var ok = data && (data.ok === true || data.Ok === true);
    if (!ok) {
      showOtpError((data && (data.message || data.Message)) || "Invalid code.");
      return;
    }
    state.emailVerified = !!(data.emailVerified || data.EmailVerified);
    state.identityBound = !!(data.identityBound || data.IdentityBound);
    var token = data.accessToken || data.AccessToken;
    if (token) {
      state.token = token;
      state.expiresUtc = data.expiresUtc || data.ExpiresUtc || state.expiresUtc;
      persistSession(data);
      connectHub();
    } else {
      persistSession(data);
    }
    applyHistoryMessages(data.history || data.History);

    var needsMatch = !!(data.needsMatchSelect || data.NeedsMatchSelect);
    var matches = data.matches || data.Matches || [];
    if (needsMatch && matches.length) {
      renderMatchOptions(matches);
      setOtpVisible(false);
      setMatchVisible(true);
      return;
    }

    finishIdentityUi();
    if (state.identityBound) {
      addMessage("System", "Email verified and account linked. You can ask about visits and jobs.", "tp-msg-system");
    } else {
      addMessage("System",
        (data.message || data.Message)
          || "Email verified. We could not match an existing account - ask a general question or talk to a person.",
        "tp-msg-system");
    }
  }

  function resumeVerifiedSession() {
    setOtpVisible(false);
    return postJson("/svc/c8q3/widget/otp/verify", {
      chatSessionId: state.chatSessionId,
      code: ""
    }, state.token).then(applyVerifyResult).catch(function (err) {
      showOtpError(err && err.message ? err.message : "Could not restore the verified session.");
      setOtpVisible(true);
    });
  }

  function verifyOtp() {
    var codeInput = document.getElementById("tp-otp-code");
    var code = codeInput ? codeInput.value.trim() : "";
    showOtpError("");
    if (!code || code.length < 4) {
      showOtpError("Enter the verification code from your email.");
      return Promise.resolve();
    }
    var btn = document.getElementById("tp-chat-otp-verify");
    if (btn) btn.disabled = true;
    return postJson("/svc/c8q3/widget/otp/verify", {
      chatSessionId: state.chatSessionId,
      code: code
    }, state.token).then(applyVerifyResult).catch(function (err) {
      showOtpError(err && err.message ? err.message : "Could not verify code.");
    }).then(function () {
      if (btn) btn.disabled = false;
    });
  }

  function renderMatchOptions(matches) {
    var list = document.getElementById("tp-chat-match-list");
    if (!list) return;
    list.innerHTML = "";
    showMatchError("");
    for (var i = 0; i < matches.length; i++) {
      (function (m) {
        var matchId = m.matchId || m.MatchId;
        var name = m.displayName || m.DisplayName || "Account";
        var addr = m.addressPreview || m.AddressPreview || "";
        var source = m.source || m.Source || "";
        var btn = el("button", "tp-match-card");
        btn.type = "button";
        btn.innerHTML = "<strong>" + escapeHtml(name) + "</strong>"
          + (addr ? "<span>" + escapeHtml(addr) + "</span>" : "")
          + (source ? "<em>" + escapeHtml(source) + "</em>" : "");
        btn.addEventListener("click", function () {
          bindMatch(matchId);
        });
        list.appendChild(btn);
      })(matches[i]);
    }
  }

  function bindMatch(matchId) {
    showMatchError("");
    return postJson("/svc/c8q3/widget/identity/bind", {
      chatSessionId: state.chatSessionId,
      matchId: matchId
    }, state.token).then(function (data) {
      var ok = data && (data.ok === true || data.Ok === true);
      if (!ok) {
        showMatchError((data && (data.message || data.Message)) || "Could not link that account.");
        return;
      }
      state.identityBound = true;
      var token = data.accessToken || data.AccessToken;
      if (token) {
        state.token = token;
        state.expiresUtc = data.expiresUtc || data.ExpiresUtc || state.expiresUtc;
        persistSession(data);
        connectHub();
      } else {
        persistSession(data);
      }
      finishIdentityUi();
      addMessage("System", "Account linked. You can ask about visits and jobs.", "tp-msg-system");
    }).catch(function (err) {
      showMatchError(err && err.message ? err.message : "Could not link that account.");
    });
  }

  function continueWithoutAccount() {
    finishIdentityUi();
    addMessage("System",
      "Continuing without a linked account. General questions, New enquiry, and Talk to a person are available.",
      "tp-msg-system");
  }

  function setFormVisible(show) {
    var form = document.getElementById("tp-chat-form");
    var panel = document.getElementById("tp-chat-panel");
    if (!form || !panel) return;
    if (show) {
      panel.classList.add("tp-form-open");
      form.classList.add("tp-show");
    } else {
      panel.classList.remove("tp-form-open");
      form.classList.remove("tp-show");
    }
  }

  function showFormError(msg) {
    var err = document.getElementById("tp-chat-form-error");
    if (!err) return;
    if (msg) {
      err.textContent = msg;
      err.classList.add("tp-show");
    } else {
      err.textContent = "";
      err.classList.remove("tp-show");
    }
  }

  function openWidgetForm(moduleType) {
    showFormError("");
    setFormVisible(true);
    var title = document.getElementById("tp-form-title");
    if (title) title.textContent = "Loading form...";
    var fieldsHost = document.getElementById("tp-form-fields");
    if (fieldsHost) fieldsHost.innerHTML = "";

    return postJson("/svc/c8q3/widget/forms/prefill", {
      chatSessionId: state.chatSessionId,
      moduleType: moduleType
    }, state.token).then(function (prefill) {
      return authFetch(apiUrl("/svc/c8q3/widget/forms/schemas"), {
        headers: { Authorization: "Bearer " + state.token, Accept: "application/json" }
      }).then(function (res) {
        return res.json().then(function (schemas) {
          return { prefill: prefill, schemas: schemas };
        });
      });
    }).then(function (bundle) {
      var schemas = bundle.schemas || [];
      var schema = null;
      for (var i = 0; i < schemas.length; i++) {
        var s = schemas[i];
        if ((s.moduleType || s.ModuleType) === moduleType) {
          schema = s;
          break;
        }
      }
      if (!schema) throw new Error("Form schema not found.");
      state.activeFormModule = moduleType;
      state.activeFormVersion = schema.schemaVersion || schema.SchemaVersion || 1;
      if (title) title.textContent = schema.title || schema.Title || moduleType;
      var values = (bundle.prefill && (bundle.prefill.values || bundle.prefill.Values)) || {};
      renderFormFields(schema.fields || schema.Fields || [], values);
    }).catch(function (err) {
      showFormError(err && err.message ? err.message : "Could not open form.");
    });
  }

  function renderFormFields(fields, values) {
    var host = document.getElementById("tp-form-fields");
    if (!host) return;
    host.innerHTML = "";
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      var name = f.name || f.Name;
      var label = f.label || f.Label || name;
      var type = (f.type || f.Type || "text").toLowerCase();
      var wrap = el("div", "tp-field");
      var lab = el("label", null, label + ((f.required || f.Required) ? " *" : ""));
      lab.setAttribute("for", "tp-form-" + name);
      var input;
      if (type === "textarea") {
        input = document.createElement("textarea");
        input.rows = 3;
      } else {
        input = document.createElement("input");
        input.type = (type === "email" || type === "tel" || type === "date") ? type : "text";
      }
      input.id = "tp-form-" + name;
      input.setAttribute("data-field", name);
      if (values && values[name]) input.value = values[name];
      wrap.appendChild(lab);
      wrap.appendChild(input);
      host.appendChild(wrap);
    }
  }

  function collectFormValues() {
    var values = {};
    var host = document.getElementById("tp-form-fields");
    if (!host) return values;
    var nodes = host.querySelectorAll("[data-field]");
    for (var i = 0; i < nodes.length; i++) {
      values[nodes[i].getAttribute("data-field")] = nodes[i].value;
    }
    return values;
  }

  function submitWidgetForm() {
    showFormError("");
    var btn = document.getElementById("tp-chat-form-submit");
    if (btn) btn.disabled = true;
    var idem = "ui-" + state.chatSessionId + "-" + state.activeFormModule + "-" + Date.now();
    return postJson("/svc/c8q3/widget/forms/submit", {
      chatSessionId: state.chatSessionId,
      moduleType: state.activeFormModule,
      schemaVersion: state.activeFormVersion || 1,
      values: collectFormValues(),
      idempotencyKey: idem
    }, state.token).then(function (data) {
      var ok = data && (data.ok === true || data.Ok === true);
      var msg = (data && (data.message || data.Message)) || (ok ? "Submitted." : "Submit failed.");
      if (!ok) {
        showFormError(msg);
        return;
      }
      setFormVisible(false);
      addMessage("System", msg, "tp-msg-system");
    }).catch(function (err) {
      showFormError(err && err.message ? err.message : "Submit failed.");
    }).then(function () {
      if (btn) btn.disabled = false;
    });
  }

  function ensureIdentityFlow() {
    if (state.identityBound) {
      finishIdentityUi();
      return Promise.resolve();
    }
    setPreChatVisible(false);
    setMatchVisible(false);
    if (state.emailVerified) {
      return resumeVerifiedSession();
    }
    setOtpVisible(true);
    if (state.otpSent) return Promise.resolve();
    return sendOtp().catch(function (err) {
      showOtpError(err && err.message ? err.message : "Could not send verification email.");
    });
  }

  function autosizeInput(input) {
    if (!input) return;
    input.style.height = "auto";
    var next = Math.min(140, Math.max(44, input.scrollHeight));
    input.style.height = next + "px";
  }

  function refreshPending() {
    var box = document.getElementById("tp-chat-pending");
    if (!box) return;
    box.innerHTML = "";
    for (var i = 0; i < state.pendingAttachments.length; i++) {
      (function (att, idx) {
        var chip = el("span", "tp-pending-chip", att.Name || att.name || "file");
        var removeBtn = el("button", "tp-pending-remove", "x");
        removeBtn.type = "button";
        removeBtn.addEventListener("click", function () {
          state.pendingAttachments.splice(idx, 1);
          refreshPending();
        });
        chip.appendChild(removeBtn);
        box.appendChild(chip);
      })(state.pendingAttachments[i], i);
    }
  }

  function downloadAttachment(att) {
    var blobPath = att.BlobPath || att.blobPath;
    if (!blobPath || !state.chatSessionId || !state.token) return;
    var url = apiUrl("/svc/c8q3/attachment/download?chatSessionId=" + encodeURIComponent(state.chatSessionId)
      + "&blobPath=" + encodeURIComponent(blobPath));
    authFetch(url, { headers: { Authorization: "Bearer " + state.token } })
      .then(function (res) {
        if (!res.ok) throw new Error("Download failed");
        return res.blob().then(function (blob) {
          var objectUrl = URL.createObjectURL(blob);
          var a = document.createElement("a");
          a.href = objectUrl;
          a.download = att.Name || att.name || "file";
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(function () { URL.revokeObjectURL(objectUrl); }, 1000);
        });
      })
      .catch(function () {
        addMessage("System", "Could not download attachment.", "tp-msg-system");
      });
  }

  function showTypingIndicator(actorName, isAi) {
    var box = document.getElementById("tp-chat-messages");
    if (!box) return;
    var existing = document.getElementById("tp-chat-typing-active");
    if (existing) existing.remove();

    var wrap = el("div", "tp-typing-indicator");
    wrap.id = "tp-chat-typing-active";

    var dots = el("span", "tp-typing-dots");
    dots.appendChild(el("span", "tp-typing-dot"));
    dots.appendChild(el("span", "tp-typing-dot"));
    dots.appendChild(el("span", "tp-typing-dot"));
    wrap.appendChild(dots);

    var label = isAi ? (assistantLabel() + " is thinking...") : (actorName + " is typing...");
    wrap.appendChild(el("span", null, label));

    box.appendChild(wrap);
    box.scrollTop = box.scrollHeight;
  }

  function hideTypingIndicator() {
    var existing = document.getElementById("tp-chat-typing-active");
    if (existing) existing.remove();
  }

  function addMessage(sender, text, css, attachments, messageId) {
    hideTypingIndicator();
    var box = document.getElementById("tp-chat-messages");
    if (!box) return;
    if (messageId) {
      var key = String(messageId);
      if (state.renderedIds[key]) return;
      state.renderedIds[key] = true;
    }

    var wrap = el("div", "tp-msg " + (css || ""));
    if (messageId) wrap.setAttribute("data-msg-id", String(messageId));

    // Message meta & badges
    var meta = el("span", "tp-msg-meta");
    meta.textContent = sender;

    if (css && css.indexOf("tp-msg-agent") !== -1) {
      var agentBadge = el("span", "tp-badge-agent", "Verified Agent");
      meta.appendChild(agentBadge);
    } else if (css && css.indexOf("tp-msg-ai") !== -1) {
      var aiBadge = el("span", "tp-badge-ai", "AI");
      meta.appendChild(aiBadge);
    }

    var now = new Date();
    var timeStr = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    meta.appendChild(el("span", null, "· " + timeStr));

    wrap.appendChild(meta);

    var body = el("div", "tp-md");
    body.innerHTML = renderMarkdown(text || "");
    wrap.appendChild(body);

    if (attachments && attachments.length) {
      var files = el("div", "tp-msg-files");
      for (var i = 0; i < attachments.length; i++) {
        (function (a) {
          var name = a.Name || a.name || "file";
          var ct = String(a.ContentType || a.contentType || "").toLowerCase();
          var isImg = ct.indexOf("image/") === 0 || /\.(jpe?g|png)$/i.test(name);
          if (isImg && (a.BlobPath || a.blobPath) && state.token && state.chatSessionId) {
            var thumbWrap = el("a", "tp-msg-file-img");
            thumbWrap.href = "#";
            thumbWrap.title = name;
            var img = document.createElement("img");
            img.alt = name;
            img.loading = "lazy";
            thumbWrap.appendChild(img);
            thumbWrap.addEventListener("click", function (ev) {
              ev.preventDefault();
              downloadAttachment(a);
            });
            files.appendChild(thumbWrap);
            var url = apiUrl("/svc/c8q3/attachment/download?chatSessionId=" + encodeURIComponent(state.chatSessionId)
              + "&blobPath=" + encodeURIComponent(a.BlobPath || a.blobPath));
            authFetch(url, { headers: { Authorization: "Bearer " + state.token } })
              .then(function (res) { return res.ok ? res.blob() : null; })
              .then(function (blob) {
                if (!blob) return;
                var objectUrl = URL.createObjectURL(blob);
                img.src = objectUrl;
              })
              .catch(function () { /* keep link-only fallback */ });
          } else {
            var link = el("a", "tp-msg-file", name);
            link.href = "#";
            link.addEventListener("click", function (ev) {
              ev.preventDefault();
              downloadAttachment(a);
            });
            files.appendChild(link);
          }
        })(attachments[i]);
      }
      wrap.appendChild(files);
    }

    box.appendChild(wrap);
    box.scrollTop = box.scrollHeight;
  }

  function renderIncomingMessage(msg) {
    if (!msg) return;
    var id = msg.Id || msg.id;
    var sender = String(msg.Sender || msg.sender || "").toLowerCase();
    var msgType = String(msg.MessageType || msg.messageType || "");

    if (sender === "user") return;
    if (msgType.toLowerCase() === "visitorcontact") return;

    if (sender === "agent") {
      state.isAgentHandling = true;
      var statusText = document.getElementById("tp-chat-header-status-text");
      if (statusText) statusText.textContent = "Agent connected";
    }

    var name = msg.DisplayName || msg.displayName
      || (sender === "agent" ? "Agent" : (sender === "system" ? "System" : assistantLabel()));
    var css = sender === "agent" ? "tp-msg-agent" : (sender === "system" ? "tp-msg-system" : "tp-msg-ai");
    var atts = msg.Attachments || msg.attachments || [];
    addMessage(name, msg.Text || msg.text || "", css, atts, id);
  }

  function startPolling() {
    if (state.pollTimer) return;
    state.pollTimer = setInterval(function () { pollMessages(); }, 3500);
  }

  function pollMessages() {
    if (!state.token || !state.chatSessionId) return;
    authFetch(apiUrl("/svc/c8q3/messages/" + encodeURIComponent(state.chatSessionId)), {
      headers: { Authorization: "Bearer " + state.token, Accept: "application/json" }
    }).then(function (res) {
      return res.text().then(function (raw) {
        if (!res.ok) return;
        var list = null;
        try { list = raw ? JSON.parse(raw) : []; } catch (e) { list = []; }
        if (!list || !list.length) return;
        for (var i = 0; i < list.length; i++) {
          renderIncomingMessage(list[i]);
        }
      });
    }).catch(function () { /* ignore poll errors */ });
  }

  function apiUrl(path) {
    return cfg.apiBase + path;
  }

  function applyStartResponse(data) {
    state.token = data.accessToken || data.AccessToken;
    state.chatSessionId = data.chatSessionId || data.ChatSessionId;
    state.hubPath = data.hubPath || data.HubPath || "/deskline";
    state.expiresUtc = data.expiresUtc || data.ExpiresUtc || null;
    state.liveStopped = false;
    state.emailVerified = !!(data.emailVerified || data.EmailVerified);
    state.identityBound = !!(data.identityBound || data.IdentityBound);
    persistSession(data);
    if (data.branding || data.Branding) applyBranding(data.branding || data.Branding);
    return data;
  }

  function refreshVisitorSession() {
    if (state.refreshingSession) return state.refreshingSession;
    if (!cfg.siteKey) {
      return Promise.reject(new Error("Missing data-site-key (format CompanyName|key)."));
    }
    if (!hasVisitorIdentity()) {
      return Promise.reject(new Error("Valid chat Bearer token required."));
    }
    state.token = null;
    state.chatSessionId = null;
    state.hub = null;
    clearPersistedSession();
    state.refreshingSession = postJson("/svc/c8q3/widget/start", {
      siteKey: cfg.siteKey,
      origin: window.location.origin || "*",
      visitorName: (cfg.visitorName || "").trim(),
      visitorEmail: (cfg.visitorEmail || "").trim(),
      visitorPhone: (cfg.visitorPhone || "").trim(),
      phone: (cfg.visitorPhone || "").trim()
    }).then(function (data) {
      applyStartResponse(data);
      connectHub();
      startPolling();
      pollMessages();
      return data;
    }).then(function (data) {
      state.refreshingSession = null;
      return data;
    }, function (err) {
      state.refreshingSession = null;
      throw err;
    });
    return state.refreshingSession;
  }

  function authFetch(url, options, retried) {
    options = options || {};
    options.headers = options.headers || {};
    if (state.token) options.headers.Authorization = "Bearer " + state.token;
    return fetch(url, options).then(function (res) {
      if (res.status !== 401 || retried || !hasVisitorIdentity()) return res;
      return refreshVisitorSession().then(function () {
        var retry = {
          method: options.method,
          headers: options.headers || {},
          body: options.body
        };
        retry.headers.Authorization = "Bearer " + state.token;
        return authFetch(url, retry, true);
      });
    });
  }

  function postJson(path, body, token, retried) {
    var headers = { "Content-Type": "application/json", "Accept": "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    return fetch(apiUrl(path), {
      method: "POST",
      headers: headers,
      body: JSON.stringify(body || {})
    }).then(function (res) {
      return res.text().then(function (raw) {
        var data = null;
        try { data = raw ? JSON.parse(raw) : null; } catch (e) { data = { message: raw }; }
        if (res.status === 401 && token && !retried && hasVisitorIdentity()) {
          return refreshVisitorSession().then(function () {
            return postJson(path, body, state.token, true);
          });
        }
        if (!res.ok) {
          var msg = (data && (data.message || data.Message)) || (res.status + " " + res.statusText);
          throw new Error(msg);
        }
        return data;
      });
    });
  }

  function ensureSession() {
    if (state.token && state.chatSessionId && tokenExpired(state.token, state.expiresUtc) && hasVisitorIdentity()) {
      return refreshVisitorSession().then(function () {
        return ensureIdentityFlow();
      });
    }
    if (state.token && state.chatSessionId) {
      setPreChatVisible(false);
      if (!state.hub) {
        connectHub();
        startPolling();
        pollMessages();
      }
      return ensureIdentityFlow();
    }
    if (!cfg.siteKey) {
      return Promise.reject(new Error("Missing data-site-key (format CompanyName|key)."));
    }
    if (!state.preChatDone || !hasVisitorIdentity()) {
      state.preChatDone = false;
      setPreChatVisible(true);
      return Promise.reject(new Error("PRECHAT_REQUIRED"));
    }
    setPreChatVisible(false);
    setConnectionBanner("reconnecting", "Starting chat session...");
    return postJson("/svc/c8q3/widget/start", {
      siteKey: cfg.siteKey,
      origin: window.location.origin || "*",
      visitorName: (cfg.visitorName || "").trim(),
      visitorEmail: (cfg.visitorEmail || "").trim(),
      visitorPhone: (cfg.visitorPhone || "").trim(),
      phone: (cfg.visitorPhone || "").trim()
    }).then(function (data) {
      applyStartResponse(data);
      state.otpSent = false;
      setConnectionBanner("connected");
      if (!state.welcomeShown && cfg.welcomeMessage) {
        addMessage(assistantLabel(), cfg.welcomeMessage, "tp-msg-ai");
        state.welcomeShown = true;
      }
      addMessage("System",
        state.identityBound
          ? ("Welcome back " + (cfg.visitorName || "").trim() + ". Your account is linked.")
          : (state.emailVerified
            ? ("Welcome back " + (cfg.visitorName || "").trim() + ".")
            : ("Welcome " + (cfg.visitorName || "").trim() + ". Verify your email to continue.")),
        "tp-msg-system");
      connectHub();
      startPolling();
      pollMessages();
      return ensureIdentityFlow();
    });
  }

  function upsertStreamMessage(streamId, text) {
    hideTypingIndicator();
    var tempId = "stream-" + streamId;
    var box = document.getElementById("tp-chat-messages");
    if (!box) return;
    var existing = box.querySelector('[data-msg-id="' + tempId + '"]');
    if (existing) {
      var md = existing.querySelector(".tp-md");
      if (md) md.innerHTML = renderMarkdown(text);
      box.scrollTop = box.scrollHeight;
      return;
    }
    var wrap = el("div", "tp-msg tp-msg-ai");
    wrap.setAttribute("data-msg-id", tempId);
    var meta = el("span", "tp-msg-meta");
    meta.textContent = assistantLabel();
    meta.appendChild(el("span", "tp-badge-ai", "AI"));
    wrap.appendChild(meta);
    var body = el("div", "tp-md");
    body.innerHTML = renderMarkdown(text);
    wrap.appendChild(body);
    box.appendChild(wrap);
    box.scrollTop = box.scrollHeight;
  }

  function signalRReady() {
    return !!(window.TpChatSignalR && window.jQuery && typeof window.jQuery.hubConnection === "function");
  }

  function connectHub() {
    if (!state.token) {
      setConnectionBanner("polling", "Live socket unavailable - using polling");
      startPolling();
      return;
    }
    if (!signalRReady()) {
      if (state.signalRWait < 24) {
        state.signalRWait += 1;
        setConnectionBanner("reconnecting", "Connecting to live updates...");
        setTimeout(connectHub, 250);
        return;
      }
      setConnectionBanner("polling", "Live socket unavailable - using polling");
      startPolling();
      return;
    }
    state.signalRWait = 0;
    setConnectionBanner("reconnecting", "Connecting to live updates...");
    window.TpChatSignalR.connect({
      apiBase: cfg.apiBase,
      hubPath: state.hubPath || "/deskline",
      accessToken: state.token,
      chatSessionId: state.chatSessionId,
      handlers: {
        onConnectionState: function (change) {
          if (!change) return;
          if (state.liveStopped || !state.token || !state.chatSessionId) return;
          if (change.state === "connected") {
            setConnectionBanner("connected");
          } else if (change.state === "reconnecting") {
            setConnectionBanner("reconnecting", "Reconnecting to live socket...");
          } else if (change.state === "disconnected") {
            setConnectionBanner("polling", "Live socket disconnected. Checking automatically.");
            startPolling();
          }
        },
        onTyping: function (payload) {
          if (!payload) return;
          var typing = !!(payload.isTyping || payload.IsTyping);
          var name = payload.displayName || payload.DisplayName || "Agent";
          var isAi = !!(payload.isAi || payload.IsAi);
          if (typing) showTypingIndicator(name, isAi);
          else hideTypingIndicator();
        },
        onAssistantDelta: function (payload) {
          if (!payload) return;
          var streamId = payload.streamId || payload.StreamId;
          var delta = payload.delta || payload.Delta || "";
          if (!streamId) return;
          state.streamBuffers[streamId] = (state.streamBuffers[streamId] || "") + delta;
          upsertStreamMessage(streamId, state.streamBuffers[streamId]);
        },
        onAssistantComplete: function (payload) {
          if (!payload) return;
          var streamId = payload.streamId || payload.StreamId;
          var message = payload.message || payload.Message;
          if (streamId) {
            var node = document.querySelector('#tp-chat-messages [data-msg-id="stream-' + streamId + '"]');
            if (node) node.remove();
            delete state.streamBuffers[streamId];
          }
          if (message) renderIncomingMessage(message);
        },
        onReceiveMessage: function (message) {
          renderIncomingMessage(message);
        }
      }
    }).done(function (h) {
      state.hub = h;
      setConnectionBanner("connected");
    }).fail(function () {
      setConnectionBanner("polling", "Live socket unavailable - polling active");
      startPolling();
    });
  }

  function notifyTyping(isTyping) {
    if (!state.hub) return;
    if (isTyping) state.hub.typingStart();
    else state.hub.typingEnd();
  }

  function setBusy(busy) {
    state.busy = busy;
    ["tp-chat-input", "tp-chat-send", "tp-chat-escalate", "tp-chat-header-escalate", "tp-chat-mic", "tp-chat-attach"].forEach(function (id) {
      var node = document.getElementById(id);
      if (node) node.disabled = !!busy;
    });
  }

  function maybeOfferQuoteForm(text) {
    if (!text || !state.token || !state.chatSessionId) return;
    postJson("/svc/c8q3/widget/forms/suggest", {
      chatSessionId: state.chatSessionId,
      text: text
    }, state.token).then(function (s) {
      if (!s || !(s.ok === true || s.Ok === true)) return;
      if (!(s.looksLikeQuoteOrEstimate || s.LooksLikeQuoteOrEstimate)) return;
      addMessage("System",
        "Sounds like you want a quote or estimate for some work. "
        + "Use Quote / estimate if your account is linked, or New enquiry if you are a new customer.",
        "tp-msg-system");
    }).catch(function () { /* ignore */ });
  }

  function sendMessage(text, attachments) {
    attachments = attachments || [];
    if ((!text && !attachments.length) || state.busy) return;
    setBusy(true);

    addMessage("You", text || ("[Attached " + attachments.length + " file(s)]"), "tp-msg-user", attachments);
    showTypingIndicator(assistantLabel(), true);

    ensureSession()
      .then(function () {
        return postJson("/svc/c8q3/message", {
          ChatSessionId: state.chatSessionId,
          Text: text || "",
          Attachments: attachments
        }, state.token);
      })
      .then(function (data) {
        var assistant = data.assistantMessage || data.AssistantMessage;
        if (assistant) {
          renderIncomingMessage(assistant);
        } else {
          pollMessages();
        }
        maybeOfferQuoteForm(text);
      })
      .catch(function (err) {
        hideTypingIndicator();
        addMessage("System", "Error: " + (err && err.message ? err.message : err), "tp-msg-system");
      })
      .then(function () {
        setBusy(false);
        var input = document.getElementById("tp-chat-input");
        if (input) input.focus();
      });
  }

  function postAttachment(file, retried) {
    var fd = new FormData();
    fd.append("chatSessionId", String(state.chatSessionId));
    fd.append("file", file);
    return fetch(apiUrl("/svc/c8q3/attachment"), {
      method: "POST",
      headers: { Authorization: "Bearer " + state.token },
      body: fd
    }).then(function (res) {
      return res.text().then(function (raw) {
        var data = null;
        try { data = raw ? JSON.parse(raw) : null; } catch (e) { data = null; }
        if (res.status === 401 && !retried && hasVisitorIdentity()) {
          return refreshVisitorSession().then(function () {
            return postAttachment(file, true);
          });
        }
        if (!res.ok) throw new Error((data && (data.message || data.Message)) || "Upload failed");
        return data;
      });
    });
  }

  function uploadFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;

    ensureSession().then(function () {
      files.forEach(function (file) {
        if (window.TpChatRich && typeof window.TpChatRich.isAllowedFile === "function" && !window.TpChatRich.isAllowedFile(file)) {
          addMessage("System", "Only JPEG, PNG or PDF files are allowed.", "tp-msg-system");
          return;
        }
        if (!state.token) {
          addMessage("System", "Attachment upload failed: chat session is not ready. Close and reopen the chat.", "tp-msg-system");
          return;
        }
        postAttachment(file).then(function (dto) {
          state.pendingAttachments.push({
            AttachmentId: dto.AttachmentId || dto.attachmentId,
            Name: dto.Name || dto.name,
            ContentType: dto.ContentType || dto.contentType,
            SizeBytes: dto.SizeBytes || dto.sizeBytes || 0,
            BlobPath: dto.BlobPath || dto.blobPath,
            DownloadUrl: dto.DownloadUrl || dto.downloadUrl
          });
          refreshPending();
        }).catch(function (err) {
          addMessage("System", "Attachment upload failed: " + (err && err.message ? err.message : err), "tp-msg-system");
        });
      });
    }).catch(function (err) {
      addMessage("System", "Could not attach file: " + (err && err.message ? err.message : err), "tp-msg-system");
    });
  }

  function bindWidgetVoiceDictation(input, micBtn) {
    if (!input || !micBtn) return;
    if (micBtn.getAttribute("data-tp-stt-bound")) return;
    if (!window.TpChatRich || typeof window.TpChatRich.bindVoiceDictation !== "function") {
      micBtn.disabled = true;
      micBtn.title = "Voice dictation is not supported in this browser";
      return;
    }
    window.TpChatRich.bindVoiceDictation(input, micBtn, {
      lang: "en-GB",
      onUnsupported: function () {
        addMessage("System", "Speech-to-text is not supported in this browser. Try Chrome or Edge.", "tp-msg-system");
      },
      onError: function (err) {
        if (err === "not-allowed" || err === "service-not-allowed") {
          addMessage("System", "Microphone access denied. Allow permission and try again.", "tp-msg-system");
        }
      }
    });
    micBtn.setAttribute("data-tp-stt-bound", "1");
  }

  function escalate() {
    if (!state.token || !state.chatSessionId || state.busy) return;
    setBusy(true);
    postJson("/svc/c8q3/escalate", {
      ChatSessionId: state.chatSessionId,
      Reason: "Visitor requested a human from chat widget"
    }, state.token)
      .then(function () {
        addMessage("System", "Queued for a human dispatcher. Keep this window open for their reply.", "tp-msg-system");
        startPolling();
        pollMessages();
        if (state.hub && state.hub.joinSession) {
          state.hub.joinSession(state.chatSessionId);
        } else {
          connectHub();
        }
      })
      .catch(function (err) {
        addMessage("System", "Escalate failed: " + (err && err.message ? err.message : err), "tp-msg-system");
      })
      .then(function () { setBusy(false); });
  }

  function setEndConfirmVisible(show) {
    var box = document.getElementById("tp-chat-end-confirm");
    if (!box) return;
    if (show) {
      box.classList.add("tp-show");
      var cancel = document.getElementById("tp-chat-end-cancel");
      if (cancel) cancel.focus();
    } else {
      box.classList.remove("tp-show");
    }
  }

  function closeChatPanel() {
    state.open = false;
    var panel = document.getElementById("tp-chat-panel");
    if (panel) panel.classList.remove("tp-open");
    setEndConfirmVisible(false);
  }

  function resetEndedChatUi() {
    state.liveStopped = true;
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
    if (state.hub && typeof state.hub.stop === "function") {
      try { state.hub.stop(); } catch (e) { /* ignore */ }
    }
    state.hub = null;
    state.token = null;
    state.chatSessionId = null;
    state.preChatDone = false;
    state.emailVerified = false;
    state.identityBound = false;
    state.otpSent = false;
    state.isAgentHandling = false;
    state.pendingAttachments = [];
    state.renderedIds = {};
    state.streamBuffers = {};
    clearPersistedSession();
    hideTypingIndicator();
    setFormVisible(false);
    setOtpVisible(false);
    setMatchVisible(false);
    setIdentityShellOpen(false);
    var box = document.getElementById("tp-chat-messages");
    if (box) box.innerHTML = "";
    var input = document.getElementById("tp-chat-input");
    if (input) input.value = "";
    refreshPending();
    setBusy(false);
    setPreChatVisible(true);
    var banner = document.getElementById("tp-chat-conn-banner");
    if (banner) {
      banner.className = "";
      banner.innerHTML = "";
      banner.style.display = "none";
    }
    var statusText = document.getElementById("tp-chat-header-status-text");
    if (statusText) statusText.textContent = "AI Assistant";
    var dot = document.getElementById("tp-chat-status-dot");
    if (dot) dot.className = "tp-header-status-dot";
    state.welcomeShown = false;
    closeChatPanel();
  }

  function endChat() {
    if (state.busy) return;
    if (!state.token || !state.chatSessionId) {
      resetEndedChatUi();
      return;
    }
    setEndConfirmVisible(true);
  }

  function confirmEndChat() {
    if (state.busy) return;
    if (!state.token || !state.chatSessionId) {
      resetEndedChatUi();
      return;
    }
    setEndConfirmVisible(false);
    setBusy(true);
    postJson("/svc/c8q3/session/end", {
      ChatSessionId: state.chatSessionId,
      Reason: "Visitor ended chat from widget"
    }, state.token)
      .then(function () {
        resetEndedChatUi();
      })
      .catch(function (err) {
        addMessage("System", "Could not end chat: " + (err && err.message ? err.message : err), "tp-msg-system");
        setBusy(false);
      });
  }

  function beginChatFlow() {
    ensureSession().catch(function (err) {
      if (err && err.message === "PRECHAT_REQUIRED") return;
      addMessage("System", "Start failed: " + (err && err.message ? err.message : err), "tp-msg-system");
      setConnectionBanner("disconnected", "Failed to start chat.");
    });
  }

  function submitPreChat() {
    var nameInput = document.getElementById("tp-prechat-name");
    var emailInput = document.getElementById("tp-prechat-email");
    var phoneInput = document.getElementById("tp-prechat-phone");
    var name = nameInput ? nameInput.value.trim() : "";
    var email = emailInput ? emailInput.value.trim() : "";
    var phone = phoneInput ? phoneInput.value.trim() : "";
    showPreChatError("");
    if (!name) {
      showPreChatError("Please enter your name.");
      if (nameInput) nameInput.focus();
      return;
    }
    if (!email || email.indexOf("@") < 1) {
      showPreChatError("Please enter a valid email address.");
      if (emailInput) emailInput.focus();
      return;
    }

    cfg.visitorName = name;
    cfg.visitorEmail = email;
    cfg.visitorPhone = phone;
    state.preChatDone = true;
    var startBtn = document.getElementById("tp-chat-prechat-start");
    if (startBtn) startBtn.disabled = true;

    ensureSession()
      .then(function () {
        var input = document.getElementById("tp-chat-input");
        if (input) {
          setTimeout(function () {
            input.focus();
            autosizeInput(input);
          }, 50);
        }
      })
      .catch(function (err) {
        state.preChatDone = false;
        if (err && err.message === "PRECHAT_REQUIRED") return;
        showPreChatError(err && err.message ? err.message : "Could not start chat.");
      })
      .then(function () {
        if (startBtn) startBtn.disabled = false;
      });
  }

  function buildUi() {
    injectStylesheet();

    // Launcher button
    var launcher = el("button");
    launcher.id = "tp-chat-launcher";
    launcher.type = "button";
    launcher.innerHTML = '<svg viewBox="0 0 24 24"><path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H6l-2 2V4h16v12z"/></svg>'
      + '<span id="tp-chat-launcher-label">' + escapeHtml(cfg.launcherText || "Chat with us") + '</span>';

    // Main window panel
    var panel = el("div");
    panel.id = "tp-chat-panel";

    // Mobile drag bar
    var dragHandle = el("div", "tp-drag-handle");
    panel.appendChild(dragHandle);

    // Header
    var header = el("div");
    header.id = "tp-chat-header";

    var headerLeft = el("div", "tp-header-left");
    var avatar = el("div", "tp-header-avatar");
    avatar.id = "tp-chat-header-avatar";
    if (cfg.logoUrl) {
      avatar.innerHTML = '<img src="' + escapeHtml(cfg.logoUrl) + '" alt="" />';
      var headerImg = avatar.querySelector("img");
      if (headerImg) {
        headerImg.addEventListener("error", function () {
          avatar.innerHTML = defaultTiaIcon();
        });
      }
    } else {
      avatar.innerHTML = defaultTiaIcon();
    }
    headerLeft.appendChild(avatar);

    var headerInfo = el("div", "tp-header-info");
    var headerTitle = el("span", "tp-header-title", cfg.title);
    headerTitle.id = "tp-chat-header-title";
    headerInfo.appendChild(headerTitle);

    var headerStatus = el("span", "tp-header-status");
    var statusDot = el("span", "tp-header-status-dot");
    statusDot.id = "tp-chat-status-dot";
    headerStatus.appendChild(statusDot);
    var statusText = el("span", null, "AI Assistant");
    statusText.id = "tp-chat-header-status-text";
    headerStatus.appendChild(statusText);
    headerInfo.appendChild(headerStatus);
    headerLeft.appendChild(headerInfo);
    header.appendChild(headerLeft);

    var headerActions = el("div", "tp-header-actions");
    var escalateHeaderBtn = el("button", "tp-header-escalate-btn", "Human");
    escalateHeaderBtn.id = "tp-chat-header-escalate";
    escalateHeaderBtn.type = "button";
    escalateHeaderBtn.title = "Talk to a person";
    headerActions.appendChild(escalateHeaderBtn);

    var closeBtn = el("button", "tp-header-btn");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Close chat");
    closeBtn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>';
    headerActions.appendChild(closeBtn);
    header.appendChild(headerActions);

    // Connection state banner
    var connBanner = el("div");
    connBanner.id = "tp-chat-conn-banner";

    // Pre-chat form
    var prechat = el("div");
    prechat.id = "tp-chat-prechat";
    prechat.innerHTML = '<span class="tp-prechat-badge">Field Service Support</span>'
      + '<h3>Start a conversation</h3>'
      + '<p>Share your contact details so our dispatch team can locate your account and follow up if needed.</p>';

    var preForm = el("form");
    preForm.id = "tp-chat-prechat-form";
    function field(id, labelText, type, autocomplete) {
      var wrap = el("div", "tp-field");
      var lab = el("label", null, labelText);
      lab.setAttribute("for", id);
      var inp = document.createElement("input");
      inp.id = id;
      inp.type = type || "text";
      inp.autocomplete = autocomplete || "on";
      wrap.appendChild(lab);
      wrap.appendChild(inp);
      return wrap;
    }
    preForm.appendChild(field("tp-prechat-name", "Your name *", "text", "name"));
    preForm.appendChild(field("tp-prechat-email", "Email address *", "email", "email"));
    preForm.appendChild(field("tp-prechat-phone", "Phone number (optional)", "tel", "tel"));
    var preErr = el("div");
    preErr.id = "tp-chat-prechat-error";
    preForm.appendChild(preErr);
    var preStart = el("button", null, "Start Chat");
    preStart.id = "tp-chat-prechat-start";
    preStart.type = "submit";
    preForm.appendChild(preStart);
    prechat.appendChild(preForm);

    // Email OTP step
    var otp = el("div");
    otp.id = "tp-chat-otp";
    otp.innerHTML = '<span class="tp-prechat-badge">Verify email</span>'
      + '<h3>Enter your code</h3>'
      + '<p>We sent a verification code to <strong id="tp-otp-email-hint"></strong>. '
      + 'Enter it below to continue.</p>';
    var otpStatus = el("div");
    otpStatus.id = "tp-otp-status";
    otpStatus.className = "tp-otp-status";
    otp.appendChild(otpStatus);
    var otpForm = el("form");
    otpForm.id = "tp-chat-otp-form";
    var otpField = el("div", "tp-field");
    var otpLab = el("label", null, "Verification code");
    otpLab.setAttribute("for", "tp-otp-code");
    var otpInput = document.createElement("input");
    otpInput.id = "tp-otp-code";
    otpInput.type = "text";
    otpInput.inputMode = "numeric";
    otpInput.autocomplete = "one-time-code";
    otpInput.maxLength = 8;
    otpInput.placeholder = "6-digit code";
    otpField.appendChild(otpLab);
    otpField.appendChild(otpInput);
    otpForm.appendChild(otpField);
    var otpErr = el("div");
    otpErr.id = "tp-chat-otp-error";
    otpForm.appendChild(otpErr);
    var otpVerify = el("button", null, "Verify");
    otpVerify.id = "tp-chat-otp-verify";
    otpVerify.type = "submit";
    otpForm.appendChild(otpVerify);
    otp.appendChild(otpForm);
    var otpResend = el("button", "tp-link-btn", "Resend code");
    otpResend.id = "tp-chat-otp-resend";
    otpResend.type = "button";
    otp.appendChild(otpResend);

    // Match picker
    var match = el("div");
    match.id = "tp-chat-match";
    match.innerHTML = '<span class="tp-prechat-badge">Choose account</span>'
      + '<h3>Which account is yours?</h3>'
      + '<p>More than one account matched this email. Select the correct one.</p>';
    var matchList = el("div");
    matchList.id = "tp-chat-match-list";
    match.appendChild(matchList);
    var matchErr = el("div");
    matchErr.id = "tp-chat-match-error";
    match.appendChild(matchErr);
    var matchSkip = el("button", "tp-link-btn", "Continue without linking");
    matchSkip.id = "tp-chat-match-skip";
    matchSkip.type = "button";
    match.appendChild(matchSkip);

    // Create form panel
    var formPanel = el("div");
    formPanel.id = "tp-chat-form";
    formPanel.innerHTML = '<span class="tp-prechat-badge">Request</span>'
      + '<h3 id="tp-form-title">Form</h3>'
      + '<p>Review the details below, change anything that looks wrong, then submit. '
      + 'You do not need to wait in chat after submitting.</p>';
    var formFields = el("div");
    formFields.id = "tp-form-fields";
    formPanel.appendChild(formFields);
    var formErr = el("div");
    formErr.id = "tp-chat-form-error";
    formPanel.appendChild(formErr);
    var formSubmit = el("button", null, "Submit request");
    formSubmit.id = "tp-chat-form-submit";
    formSubmit.type = "button";
    formPanel.appendChild(formSubmit);
    var formCancel = el("button", "tp-link-btn", "Cancel");
    formCancel.id = "tp-chat-form-cancel";
    formCancel.type = "button";
    formPanel.appendChild(formCancel);

    // Message stream
    var messages = el("div");
    messages.id = "tp-chat-messages";

    // Quick Action Chips (Next visit / Open jobs / Talk to a person)
    var chips = el("div");
    chips.id = "tp-chat-chips";

    var chipConfigs = [
      {
        key: "nextVisit",
        label: "Next visit",
        icon: '<svg viewBox="0 0 24 24"><path d="M19 4h-1V2h-2v2H8V2H6v2H5c-1.11 0-1.99.9-1.99 2L3 20c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 16H5V10h14v10zm0-12H5V6h14v2z"/></svg>',
        intentMessage: "When is our next scheduled engineer visit?",
        needsBound: true
      },
      {
        key: "openJobs",
        label: "Open jobs",
        icon: '<svg viewBox="0 0 24 24"><path d="M22.7 19l-9.1-9.1c.9-2.3.4-5-1.5-6.9-2-2-5-2.4-7.4-1.3L9 6 6 9 1.6 4.7C.4 7.1.9 10.1 2.9 12.1c1.9 1.9 4.6 2.4 6.9 1.5l9.1 9.1c.4.4 1 .4 1.4 0l2.3-2.3c.5-.4.5-1.1.1-1.4z"/></svg>',
        intentMessage: "What are the open jobs or service calls for this site?",
        needsBound: true
      },
      {
        key: "enquire",
        label: "Enquire",
        icon: '<svg viewBox="0 0 24 24"><path d="M20 15.5c-1.25 0-2.45-.2-3.57-.57-.35-.11-.74-.03-1.02.24l-2.2 2.2c-2.83-1.44-5.15-3.75-6.59-6.59l2.2-2.21c.28-.27.36-.66.25-1.01C8.7 6.45 8.5 5.25 8.5 4c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1 0 9.39 7.61 17 17 17 .55 0 1-.45 1-1v-3.5c0-.55-.45-1-1-1z"/></svg>',
        formModule: "Call",
        needsBound: true
      },
      {
        key: "quote",
        label: "Quote / estimate",
        icon: '<svg viewBox="0 0 24 24"><path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-5 14H7v-2h7v2zm3-4H7v-2h10v2zm0-4H7V7h10v2z"/></svg>',
        formModule: "Quote",
        needsBound: true
      },
      {
        label: "Report fault",
        icon: '<svg viewBox="0 0 24 24"><path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z"/></svg>',
        formModule: "FaultJob",
        needsBound: true
      },
      {
        label: "New enquiry",
        icon: '<svg viewBox="0 0 24 24"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>',
        formModule: "NewCustomer",
        needsBound: false,
        needsEmail: true
      },
      {
        key: "human",
        label: "Talk to a person",
        icon: '<svg viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 3c1.66 0 3 1.34 3 3s-1.34 3-3 3-3-1.34-3-3 1.34-3 3-3zm0 14.2c-2.5 0-4.71-1.28-6-3.22.03-1.99 4-3.08 6-3.08 1.99 0 5.97 1.09 6 3.08-1.29 1.94-3.5 3.22-6 3.22z"/></svg>',
        action: "escalate"
      }
    ];

    chipConfigs.forEach(function (c) {
      var chipBtn = el("button", "tp-chip");
      chipBtn.type = "button";
      if (c.key) chipBtn.setAttribute("data-action-key", c.key);
      chipBtn.innerHTML = c.icon + "<span>" + escapeHtml(c.label) + "</span>";
      chipBtn.addEventListener("click", function () {
        if (c.action === "escalate") {
          escalate();
          return;
        }
        if (c.formModule) {
          if (c.needsBound && !state.identityBound) {
            addMessage("System",
              "Verify your email and link an account first, or use New enquiry / Talk to a person.",
              "tp-msg-system");
            ensureIdentityFlow();
            return;
          }
          if (c.needsEmail && !state.emailVerified && !state.identityBound) {
            addMessage("System", "Verify your email first.", "tp-msg-system");
            ensureIdentityFlow();
            return;
          }
          openWidgetForm(c.formModule);
          return;
        }
        if (!state.identityBound) {
          addMessage("System",
            "Verify your email and link an account first, or use Talk to a person for help.",
            "tp-msg-system");
          ensureIdentityFlow();
          return;
        }
        sendMessage(c.intentMessage);
      });
      chips.appendChild(chipBtn);
    });

    // Pending attachments
    var pending = el("div");
    pending.id = "tp-chat-pending";

    // Composer
    var composer = el("div");
    composer.id = "tp-chat-composer";

    var toolbar = el("div");
    toolbar.id = "tp-chat-toolbar";

    var mic = el("button", "tp-tool-btn");
    mic.id = "tp-chat-mic";
    mic.type = "button";
    mic.title = "Voice dictation (speech to text)";
    mic.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3zm5.91-3c-.49 0-.9.36-.98.85C16.52 14.2 14.47 16 12 16s-4.52-1.8-4.93-4.15c-.08-.49-.49-.85-.98-.85-.61 0-1.09.54-1 1.14.49 3 2.89 5.35 5.91 5.78V20c0 .55.45 1 1 1s1-.45 1-1v-2.08c3.02-.43 5.42-2.78 5.91-5.78.1-.6-.39-1.14-1-1.14z"/></svg><span>Mic</span>';

    var attach = el("button", "tp-tool-btn");
    attach.id = "tp-chat-attach";
    attach.type = "button";
    attach.title = "Attach photo or document (max 10MB)";
    attach.innerHTML = '<svg viewBox="0 0 24 24"><path d="M16.5 6v11.5c0 2.21-1.79 4-4 4s-4-1.79-4-4V5c0-1.38 1.12-2.5 2.5-2.5s2.5 1.12 2.5 2.5v10.5c0 .55-.45 1-1 1s-1-.45-1-1V6H10v9.5c0 1.38 1.12 2.5 2.5 2.5s2.5-1.12 2.5-2.5V5c0-2.21-1.79-4-4-4S7 2.79 7 5v12.5c0 3.04 2.46 5.5 5.5 5.5s5.5-2.46 5.5-5.5V6h-1.5z"/></svg><span>Attach</span>';

    var endBtn = el("button", "tp-tool-btn tp-tool-end", "End");
    endBtn.id = "tp-chat-end";
    endBtn.type = "button";
    endBtn.title = "End this conversation";

    var endConfirm = el("div");
    endConfirm.id = "tp-chat-end-confirm";
    endConfirm.setAttribute("role", "dialog");
    endConfirm.setAttribute("aria-modal", "true");
    endConfirm.setAttribute("aria-labelledby", "tp-chat-end-confirm-title");
    endConfirm.innerHTML = '<div class="tp-chat-end-card">'
      + '<h3 id="tp-chat-end-confirm-title">End this conversation?</h3>'
      + '<p>You can start a new chat later if you need help again.</p>'
      + '<div class="tp-chat-end-actions">'
      + '<button type="button" id="tp-chat-end-cancel">Cancel</button>'
      + '<button type="button" id="tp-chat-end-ok">End chat</button>'
      + '</div></div>';

    var file = document.createElement("input");
    file.type = "file";
    file.id = "tp-chat-file";
    file.multiple = true;
    file.accept = "image/jpeg,image/png,image/jpg,.jpg,.jpeg,.png,application/pdf,.pdf";
    file.style.display = "none";

    toolbar.appendChild(mic);
    toolbar.appendChild(attach);
    toolbar.appendChild(endBtn);
    toolbar.appendChild(file);

    var form = el("form");
    form.id = "tp-chat-composer-form";

    var inputWrap = el("div");
    inputWrap.id = "tp-chat-input-wrap";

    var input = document.createElement("textarea");
    input.id = "tp-chat-input";
    input.rows = 1;
    input.placeholder = "Type a message... Paste a screenshot, or attach JPEG/PNG/PDF";
    input.setAttribute("aria-label", "Chat message");
    input.autocomplete = "off";

    var send = el("button", null);
    send.id = "tp-chat-send";
    send.type = "submit";
    send.setAttribute("aria-label", "Send message");
    send.innerHTML = '<svg viewBox="0 0 24 24"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>';

    inputWrap.appendChild(input);
    inputWrap.appendChild(send);

    var hint = el("p", null, "Enter to send · Shift+Enter for new line · Paste screenshots · **bold** *italic*");
    hint.id = "tp-chat-hint";

    var fmtHost = el("div");
    fmtHost.id = "tp-chat-fmt-host";
    fmtHost.className = "tp-chat-fmt-host";

    form.appendChild(fmtHost);
    form.appendChild(inputWrap);
    form.appendChild(hint);

    composer.appendChild(toolbar);
    composer.appendChild(form);

    function loadTpChatRich(cb) {
      if (window.TpChatRich) { cb(); return; }
      var s = document.createElement("script");
      s.src = scriptBase + "tp-chat-rich.js";
      s.onload = function () { cb(); };
      s.onerror = function () { cb(); };
      document.head.appendChild(s);
    }

    loadTpChatRich(function () {
      if (!window.TpChatRich) {
        bindWidgetVoiceDictation(input, mic);
        return;
      }
      if (window.TpChatRich.ACCEPT) file.accept = window.TpChatRich.ACCEPT;
      if (!fmtHost.hasChildNodes()) {
        fmtHost.appendChild(window.TpChatRich.buildFormatToolbar(input, "tp-chat-fmt"));
      }
      window.TpChatRich.bindPasteScreenshots(input, function (files) {
        uploadFiles(files);
      });
      bindWidgetVoiceDictation(input, mic);
    });

    panel.appendChild(header);
    panel.appendChild(connBanner);
    panel.appendChild(prechat);
    panel.appendChild(otp);
    panel.appendChild(match);
    panel.appendChild(formPanel);
    panel.appendChild(messages);
    panel.appendChild(chips);
    panel.appendChild(pending);
    panel.appendChild(composer);
    panel.appendChild(endConfirm);
    var powered = el("div", "tp-chat-powered", "Powered by Tracker Pro");
    panel.appendChild(powered);

    document.body.appendChild(launcher);
    document.body.appendChild(panel);
    refreshBrandedUi();

    function submitComposer() {
      var text = (input.value || "").trim();
      var atts = state.pendingAttachments.splice(0, state.pendingAttachments.length);
      refreshPending();
      if (!text && !atts.length) return;
      input.value = "";
      autosizeInput(input);
      notifyTyping(false);
      sendMessage(text, atts);
    }

    function toggle(open) {
      state.open = open !== undefined ? open : !state.open;
      if (state.open) {
        panel.classList.add("tp-open");
        beginChatFlow();
        if (state.token && state.chatSessionId) {
          setTimeout(function () {
            input.focus();
            autosizeInput(input);
          }, 50);
        }
      } else {
        closeChatPanel();
      }
    }

    launcher.addEventListener("click", function () { toggle(); });
    closeBtn.addEventListener("click", function () { toggle(false); });
    escalateHeaderBtn.addEventListener("click", escalate);
    preForm.addEventListener("submit", function (e) {
      e.preventDefault();
      submitPreChat();
    });
    otpForm.addEventListener("submit", function (e) {
      e.preventDefault();
      verifyOtp();
    });
    otpResend.addEventListener("click", function () {
      state.otpSent = false;
      sendOtp().catch(function (err) {
        showOtpError(err && err.message ? err.message : "Could not resend code.");
      });
    });
    matchSkip.addEventListener("click", continueWithoutAccount);
    formSubmit.addEventListener("click", submitWidgetForm);
    formCancel.addEventListener("click", function () { setFormVisible(false); });
    endBtn.addEventListener("click", endChat);
    document.getElementById("tp-chat-end-cancel").addEventListener("click", function () {
      setEndConfirmVisible(false);
    });
    document.getElementById("tp-chat-end-ok").addEventListener("click", confirmEndChat);
    endConfirm.addEventListener("click", function (e) {
      if (e.target === endConfirm) setEndConfirmVisible(false);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && endConfirm.classList.contains("tp-show")) {
        setEndConfirmVisible(false);
      }
    });
    attach.addEventListener("click", function () { file.click(); });
    file.addEventListener("change", function () {
      uploadFiles(file.files);
      file.value = "";
    });
    input.addEventListener("input", function () {
      autosizeInput(input);
      notifyTyping(true);
      if (state.typingTimer) clearTimeout(state.typingTimer);
      state.typingTimer = setTimeout(function () { notifyTyping(false); }, 1200);
    });
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        submitComposer();
      }
    });
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      submitComposer();
    });
    autosizeInput(input);
  }

  function boot() {
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", boot);
      return;
    }
    buildUi();
    fetchBranding();
  }

  window.TrackerProChatWidget = {
    config: cfg,
    start: function () { return ensureSession(); },
    send: sendMessage,
    escalate: escalate,
    end: endChat
  };

  boot();
})(window, document);
