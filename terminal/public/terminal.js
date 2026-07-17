/* inbrain prediction terminal — live Polymarket data + Robinhood-testnet wallet signing */

const fmtMoney = (n) =>
  n >= 1e6 ? "$" + (n / 1e6).toFixed(1) + "M"
  : n >= 1e3 ? "$" + (n / 1e3).toFixed(0) + "K"
  : "$" + Math.round(n);

const esc = (s) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ═══ wallet (real EVM injected wallet · Robinhood testnet) ═══
const WALLET = (() => {
  let account = null;
  const listeners = [];
  const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);
  const emit = () => listeners.forEach((fn) => fn(account));

  async function connect() {
    if (!window.ethereum) {
      alert("No wallet detected. Install MetaMask or a Robinhood-compatible EVM wallet to connect to Robinhood testnet.");
      return null;
    }
    try {
      const accts = await window.ethereum.request({ method: "eth_requestAccounts" });
      account = (accts && accts[0]) || null;
      try { localStorage.removeItem("inbrain_wallet_off"); } catch {}
      emit();
      return account;
    } catch (e) {
      console.error("connect rejected", e);
      return null;
    }
  }

  async function disconnect() {
    account = null;
    try { localStorage.setItem("inbrain_wallet_off", "1"); } catch {}
    // best-effort real permission revoke (supported by MetaMask)
    try {
      await window.ethereum?.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] });
    } catch {}
    emit();
  }

  async function chainId() {
    try { return parseInt(await window.ethereum.request({ method: "eth_chainId" }), 16); }
    catch { return 0; }
  }

  // real EIP-712 signature of the order intent — invokes the wallet to sign
  async function signOrder(o) {
    if (!account) return null;
    const cid = await chainId();
    const payload = {
      domain: { name: "Robinhood Chain", version: "1", chainId: cid || 1 },
      types: {
        EIP712Domain: [
          { name: "name", type: "string" },
          { name: "version", type: "string" },
          { name: "chainId", type: "uint256" },
        ],
        Order: [
          { name: "market", type: "string" },
          { name: "side", type: "string" },
          { name: "amountUSDC", type: "uint256" },
          { name: "limitPriceBps", type: "uint256" },
          { name: "trader", type: "address" },
          { name: "nonce", type: "uint256" },
        ],
      },
      primaryType: "Order",
      message: {
        market: o.market,
        side: o.side,
        amountUSDC: String(o.amount),
        limitPriceBps: String(Math.round(o.price * 10000)),
        trader: account,
        nonce: String(Date.now()),
      },
    };
    return window.ethereum.request({
      method: "eth_signTypedData_v4",
      params: [account, JSON.stringify(payload)],
    });
  }

  if (window.ethereum) {
    let off = false;
    try { off = localStorage.getItem("inbrain_wallet_off") === "1"; } catch {}
    if (!off) {
      window.ethereum.request({ method: "eth_accounts" })
        .then((a) => { if (a && a[0]) { account = a[0]; emit(); } })
        .catch(() => {});
    }
    window.ethereum.on?.("accountsChanged", (a) => { account = (a && a[0]) || null; emit(); });
  }

  return { connect, disconnect, signOrder, short, onChange: (fn) => listeners.push(fn), get account() { return account; } };
})();

// nav wallet button + disconnect menu
(() => {
  const btn = document.getElementById("nav-wallet");
  if (!btn) return;

  const menu = document.createElement("div");
  menu.className = "wallet-menu";
  menu.innerHTML =
    '<div class="wallet-menu-k mono">connected · robinhood testnet</div>' +
    '<div class="wallet-addr mono" id="wallet-addr"></div>' +
    '<button class="wallet-disc mono" id="wallet-disc" type="button">Disconnect</button>';
  document.body.appendChild(menu);

  let open = false;
  const place = () => {
    const r = btn.getBoundingClientRect();
    menu.style.top = r.bottom + 8 + "px";
    menu.style.right = window.innerWidth - r.right + "px";
  };
  const close = () => { open = false; menu.classList.remove("show"); };

  btn.addEventListener("click", () => {
    if (!WALLET.account) { WALLET.connect(); return; }
    open = !open;
    if (open) {
      document.getElementById("wallet-addr").textContent = WALLET.account;
      place();
      menu.classList.add("show");
    } else close();
  });

  menu.querySelector("#wallet-disc").addEventListener("click", () => { WALLET.disconnect(); close(); });
  document.addEventListener("click", (e) => {
    if (open && !menu.contains(e.target) && e.target !== btn) close();
  });
  window.addEventListener("resize", () => { if (open) place(); });

  WALLET.onChange((acct) => {
    btn.textContent = acct ? WALLET.short(acct) : "Connect Wallet";
    btn.classList.toggle("connected", !!acct);
    if (!acct) close();
  });
})();

// ═══ prediction terminal (Robinhood Legend) ═══
(() => {
  const root = document.getElementById("rh");
  if (!root) return;

  const $ = (id) => document.getElementById(id);
  const input = $("rh-input");
  const chipsEl = $("rh-chips");
  const grid = $("rh-grid");
  const canvas = $("rh-chart");
  const ctx = canvas.getContext("2d");

  const CHIPS = ["bitcoin 150k", "trump", "fed rate cut", "ethereum etf", "recession 2026", "openai", "world cup", "election"];
  let active = null;      // current market
  let interval = "1w";
  let history = [];
  let side = "yes";

  chipsEl.innerHTML = CHIPS.map((c) => `<span class="rh-chip">${esc(c)}</span>`).join("");
  chipsEl.querySelectorAll(".rh-chip").forEach((el) =>
    el.addEventListener("click", () => { input.value = el.textContent; runQuery(el.textContent); }),
  );

  // prefer a live, contested market (10-90%) so the chart is meaningful;
  // never land on a settled 0%/100% market — fall back to the least-extreme one
  function pickBest(results) {
    const withTok = results.filter((r) => r.clobTokenId);
    const contested = withTok
      .filter((r) => r.yesProbability >= 0.1 && r.yesProbability <= 0.9)
      .sort((a, b) => b.volume24h - a.volume24h);
    if (contested[0]) return contested[0];
    const byCenter = withTok
      .slice()
      .sort((a, b) => Math.abs(0.5 - a.yesProbability) - Math.abs(0.5 - b.yesProbability));
    return byCenter[0] ?? results.find((r) => r.clobTokenId) ?? results[0];
  }

  async function runQuery(q) {
    grid.classList.add("rh-loading");
    try {
      const res = await fetch("/api/search?q=" + encodeURIComponent(q));
      const { results } = await res.json();
      if (results && results.length) selectMarket(pickBest(results));
    } catch (e) {
      console.error("query failed", e);
    } finally {
      grid.classList.remove("rh-loading");
    }
  }

  async function selectMarket(m) {
    active = m;
    const p = m.yesProbability;
    $("rh-q").textContent = m.question;
    $("rh-open").href = m.url;

    const price = $("rh-price");
    price.textContent = Math.round(p * 100) + "%";
    price.style.color = "var(--text)";
    $("rh-chg").textContent = "";

    recalc();
    await loadHistory();
  }

  async function loadHistory() {
    if (!active || !active.clobTokenId) { history = []; drawChart(); brainRead(); return; }
    $("rh-chart-empty").style.display = "flex";
    try {
      const res = await fetch(`/api/history?token=${active.clobTokenId}&interval=${interval}`);
      const d = await res.json();
      history = (d.history ?? []).filter((h) => Number.isFinite(h.p));
    } catch { history = []; }
    drawChart();
    brainRead();
  }

  function drawChart() {
    const dpr = Math.min(window.devicePixelRatio, 2);
    const W = canvas.clientWidth, H = canvas.clientHeight;
    canvas.width = W * dpr; canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    if (history.length < 2) { $("rh-chart-empty").style.display = "flex"; return; }
    $("rh-chart-empty").style.display = "none";

    const ps = history.map((h) => h.p);
    const first = ps[0], last = ps[ps.length - 1];
    const up = last >= first;
    const col = up ? "0, 224, 122" : "255, 90, 77";
    let min = Math.min(...ps), max = Math.max(...ps);
    const pad = (max - min) * 0.15 || 0.02;
    min -= pad; max += pad;
    const pad2 = 6;
    const x = (i) => pad2 + (i / (ps.length - 1)) * (W - pad2 * 2);
    const y = (v) => H - pad2 - ((v - min) / (max - min)) * (H - pad2 * 2);

    // baseline (entry) faint
    ctx.strokeStyle = "rgba(255,255,255,0.05)";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, y(first)); ctx.lineTo(W, y(first)); ctx.stroke();

    // area fill
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, `rgba(${col}, 0.22)`);
    grad.addColorStop(1, `rgba(${col}, 0)`);
    ctx.beginPath();
    ctx.moveTo(x(0), y(ps[0]));
    for (let i = 1; i < ps.length; i++) ctx.lineTo(x(i), y(ps[i]));
    ctx.lineTo(x(ps.length - 1), H); ctx.lineTo(x(0), H); ctx.closePath();
    ctx.fillStyle = grad; ctx.fill();

    // line
    ctx.beginPath();
    ctx.moveTo(x(0), y(ps[0]));
    for (let i = 1; i < ps.length; i++) ctx.lineTo(x(i), y(ps[i]));
    ctx.strokeStyle = `rgb(${col})`;
    ctx.lineWidth = 2;
    ctx.shadowColor = `rgba(${col}, 0.5)`; ctx.shadowBlur = 8;
    ctx.stroke();
    ctx.shadowBlur = 0;

    // head dot
    ctx.beginPath();
    ctx.arc(x(ps.length - 1), y(last), 3.5, 0, Math.PI * 2);
    ctx.fillStyle = `rgb(${col})`; ctx.fill();

    // price + change
    const priceEl = $("rh-price");
    priceEl.textContent = Math.round(last * 100) + "%";
    priceEl.style.color = up ? "var(--rh-green)" : "var(--rh-red)";
    const chg = (last - first) * 100;
    const chgEl = $("rh-chg");
    chgEl.textContent = `${chg >= 0 ? "▲" : "▼"} ${Math.abs(chg).toFixed(1)} pts · ${interval.toUpperCase()}`;
    chgEl.className = "rh-chg mono " + (chg >= 0 ? "pos" : "neg");
    if (active) active.yesProbability = last;
    recalc();
  }

  // Honest read: the crowd price IS the calibrated base rate (validated by
  // backtest — momentum tweaks underperform it). We surface real descriptive
  // signals + a confidence derived from real liquidity, not a fabricated edge.
  function brainRead() {
    if (!active) return;
    const p = active.yesProbability;
    const ps = history.map((h) => h.p);
    let momentum = 0, volatility = 0;
    if (ps.length >= 4) {
      const tail = Math.max(2, Math.floor(ps.length * 0.25));
      momentum = ps[ps.length - 1] - ps[ps.length - 1 - tail];
      const deltas = [];
      for (let i = 1; i < ps.length; i++) deltas.push(ps[i] - ps[i - 1]);
      const mean = deltas.reduce((a, b) => a + b, 0) / deltas.length;
      volatility = Math.sqrt(deltas.reduce((a, b) => a + (b - mean) ** 2, 0) / deltas.length);
    }

    $("rh-brain").textContent = Math.round(p * 100) + "%";

    // confidence = how much to trust the price, from real liquidity/flow
    const flow = active.volume24h;
    const conf = flow > 1e6 ? { l: "high", w: 92 } : flow > 2e5 ? { l: "high", w: 78 }
      : flow > 5e4 ? { l: "moderate", w: 55 } : flow > 5e3 ? { l: "low", w: 32 } : { l: "thin", w: 16 };
    $("rh-conf-lbl").textContent = conf.l;
    $("rh-conf-fill").style.width = conf.w + "%";

    const volLvl = volatility > 0.02 ? "high" : volatility > 0.008 ? "moderate" : "low";
    const liq = flow > 5e5 ? "deep" : flow > 5e4 ? "moderate" : "thin";
    const consensus = p > 0.85 || p < 0.15 ? "strong" : p >= 0.4 && p <= 0.6 ? "split" : "leaning";
    const momTxt = `${momentum >= 0 ? "+" : ""}${(momentum * 100).toFixed(1)} pts`;
    let resolves = "";
    if (active.endDate) {
      const days = Math.ceil((new Date(active.endDate) - Date.now()) / 8.64e7);
      if (Number.isFinite(days) && days >= 0) resolves = days === 0 ? "today" : `${days}d`;
    }
    $("rh-reason").innerHTML = [
      `consensus ${consensus} at ${Math.round(p * 100)}%`,
      `24h flow ${fmtMoney(flow)}`,
      `${momentum >= 0 ? "drifting up" : "fading"} ${momTxt}`,
      `volatility ${volLvl} · liquidity ${liq}`,
      resolves ? `resolves in ${resolves}` : null,
    ].filter(Boolean).map((t) => `<div>${t}</div>`).join("");
  }

  // ─── order ticket ───
  function recalc() {
    if (!active) return;
    const p = active.yesProbability;
    const price = side === "yes" ? p : 1 - p;
    const amt = Math.max(0, parseFloat($("rh-amt").value) || 0);
    const shares = price > 0 ? amt / price : 0;
    const payout = shares; // $1 per winning share
    const ret = payout - amt;
    const cents = price * 100;
    $("rh-avg").textContent = (cents < 1 ? "<1" : cents.toFixed(0)) + "¢";
    $("rh-shares").textContent = shares.toFixed(1);
    $("rh-payout").textContent = "$" + payout.toFixed(2);
    const retEl = $("rh-return");
    retEl.textContent = `${ret >= 0 ? "+" : ""}$${ret.toFixed(2)} (${amt ? ((ret / amt) * 100).toFixed(0) : 0}%)`;
    retEl.className = "mono " + (ret >= 0 ? "pos" : "");
  }

  $("rh-yes").addEventListener("click", () => setSide("yes"));
  $("rh-no").addEventListener("click", () => setSide("no"));
  function setSide(s) {
    side = s;
    $("rh-yes").classList.toggle("on", s === "yes");
    $("rh-no").classList.toggle("on", s === "no");
    updatePlaceBtn();
    recalc();
  }
  $("rh-amt").addEventListener("input", recalc);

  // button reflects wallet state: connect wallet → place order
  function updatePlaceBtn() {
    const place = $("rh-place");
    place.classList.remove("done");
    if (!WALLET.account) {
      place.textContent = "connect wallet";
      place.classList.remove("filled");
    } else {
      place.textContent = side === "yes" ? "place order · YES" : "place order · NO";
      place.classList.toggle("filled", side === "no");
    }
  }
  WALLET.onChange(updatePlaceBtn);
  updatePlaceBtn();

  $("rh-place").addEventListener("click", async () => {
    const place = $("rh-place");
    if (!WALLET.account) { await WALLET.connect(); return; }
    if (!active) return;
    const amt = Math.round(parseFloat($("rh-amt").value) || 0);
    place.textContent = "signing on testnet…";
    try {
      const sig = await WALLET.signOrder({
        market: active.question.slice(0, 80),
        side: side.toUpperCase(),
        amount: amt,
        price: side === "yes" ? active.yesProbability : 1 - active.yesProbability,
      });
      if (sig) {
        place.textContent = `✓ order signed · ${sig.slice(0, 10)}…`;
        place.classList.add("done");
        place.classList.remove("filled");
        setTimeout(updatePlaceBtn, 3400);
      } else {
        updatePlaceBtn();
      }
    } catch (e) {
      place.textContent = "signature rejected";
      setTimeout(updatePlaceBtn, 1800);
    }
  });

  // range switch
  document.querySelectorAll("#rh-range button").forEach((b) =>
    b.addEventListener("click", () => {
      document.querySelectorAll("#rh-range button").forEach((x) => x.classList.remove("on"));
      b.classList.add("on");
      interval = b.dataset.iv;
      loadHistory();
    }),
  );

  input.addEventListener("keydown", (e) => { if (e.key === "Enter") runQuery(input.value); });
  $("rh-run").addEventListener("click", () => runQuery(input.value));
  window.addEventListener("resize", drawChart);

  // boot the terminal with a real market
  runQuery("bitcoin");
})();
