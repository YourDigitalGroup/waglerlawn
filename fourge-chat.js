/* Fourge Chat — the website chat widget.
 * Self-contained, no dependencies. Reads the site's chat settings from
 * /data/chat.json (written by the CMS: the Chatbot page) and talks
 * only to this site's /admin/api.php (chat_start, chat_send, chat_poll, chat_end,
 * chat_tick), which hands each message to the CRM as a Live Chat message (when the
 * site has one; with Fourge AI and no CRM the chat stays on the site and is emailed)
 * and returns the replies — the CRM bot's or Fourge AI's, and the team's. The visitor's chat id is kept in localStorage so a
 * conversation carries on across pages and visits. Everything renders inside a
 * shadow root, so the site's CSS can't break the widget and the widget's CSS
 * can't touch the site. Loaded by the managed chatbot block in each page's
 * <head> (src="/fourge-chat.js" defer); the CMS also loads it with
 * data-fourge-preview to draw its live preview, which never touches the network. */
(function () {
  'use strict';
  var ME = document.currentScript;
  var PREVIEW_ONLY = !!(ME && ME.hasAttribute('data-fourge-preview'));
  if (!PREVIEW_ONLY) { if (window.__fourgeChat) return; window.__fourgeChat = true; }

  // Paths are resolved from this script's own address, so a site installed in
  // a sub-folder works the same as one at the root.
  var ROOT = (ME && ME.src) ? ME.src.replace(/[?#].*$/, '').replace(/[^\/]*$/, '') : '/';
  var CFG_URL = ROOT + 'data/chat.json';
  var API_URL = ROOT + 'admin/api.php';
  var STORE = 'fourge-chat';

  var DEFAULTS = {
    enabled: false, position: 'bottom-right', color: '#155EEF', theme: 'light', shape: 'rounded', launcher: 'icon', font: 'site',
    title: 'Chat with us', subtitle: 'We usually reply in a few seconds.', welcome: 'Hi there! How can we help today?',
    launcherText: 'Chat with us', avatar: '', askPhone: false, privacyUrl: '', startButton: 'Start chat',
    noReplyText: 'Thanks for your message. Our team will follow up by email shortly.',
    // askInfo false = no start form (details come up in the chat itself); quickReplies =
    // starter buttons; placeholder = the message box's hint; launcherAvatar = the avatar on
    // the launcher; transcripts = tell the server when a visitor leaves; stylesheet = extra
    // CSS of the site's own, loaded inside the widget.
    askInfo: true, stylesheet: '', quickReplies: [], placeholder: 'Type your message…', launcherAvatar: true
  };
  var TICK_MS = 5 * 60 * 1000;
  var FAST_MS = 2500, SLOW_MS = 12000, WAIT_MS = 60000;

  function ready(fn) { document.readyState !== 'loading' ? fn() : document.addEventListener('DOMContentLoaded', fn); }
  function load() { try { return JSON.parse(localStorage.getItem(STORE) || '{}') || {}; } catch (e) { return {}; } }
  function save(s) { try { localStorage.setItem(STORE, JSON.stringify(s)); } catch (e) {} }
  function merge(a, b) { var o = {}, k; for (k in a) o[k] = a[k]; if (b) for (k in b) if (b[k] !== undefined && b[k] !== null) o[k] = b[k]; return o; }
  function str(v, d) { v = (v == null ? '' : String(v)).trim(); return v || d || ''; }

  // ── COLOR ────────────────────────────────────────────────────────────────
  // The accent can arrive as hex (3/4/6/8 digits) or rgb()/rgba(). Text on the
  // accent is whichever of white or near-black reads better on it.
  function rgb(c) {
    c = String(c == null ? '' : c).trim();
    var m = c.match(/^#?([0-9a-f]{3,8})$/i);
    if (m) {
      var h = m[1];
      if (h.length === 3 || h.length === 4) h = h.split('').map(function (x) { return x + x; }).join('');
      h = h.slice(0, 6);
      if (h.length !== 6) return null;
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    var p = c.match(/^rgba?\(\s*([0-9.]+)[\s,]+([0-9.]+)[\s,]+([0-9.]+)/i);
    return p ? [Math.round(+p[1]), Math.round(+p[2]), Math.round(+p[3])] : null;
  }
  function lum(c) {
    var v = c.map(function (x) { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  }
  function onColor(c) {
    var x = rgb(c); if (!x) return '#ffffff';
    var L = lum(x);
    return (1.05 / (L + 0.05)) >= ((L + 0.05) / (0.0228 + 0.05)) ? '#ffffff' : '#111418';
  }
  // Every color is rewritten as #rrggbb before it goes into the CSS, so a
  // setting can only ever be a color, never CSS of its own.
  function hexOf(x) { return '#' + x.map(function (v) { v = Math.max(0, Math.min(255, Math.round(v))); return (v < 16 ? '0' : '') + v.toString(16); }).join(''); }
  function hex(c) { var x = rgb(c); return x ? hexOf(x) : ''; }
  function contrast(a, b) {
    var x = rgb(a), y = rgb(b); if (!x || !y) return 0;
    var p = lum(x), q = lum(y);
    return (Math.max(p, q) + 0.05) / (Math.min(p, q) + 0.05);
  }
  // a part of the way (t, 0–1) from color a to color b
  function mix(a, b, t) {
    var x = rgb(a), y = rgb(b); if (!x || !y) return hex(a);
    return hexOf([0, 1, 2].map(function (i) { return x[i] + (y[i] - x[i]) * t; }));
  }

  // ── THE PALETTE (1.14.186) ───────────────────────────────────────────────
  // chat.json's "colors" sets the chat part by part; whatever is left empty
  // follows: Main (the chat button, the header, the send and start buttons) is
  // the site's secondary brand color, Accent (the visitor's messages, links and
  // highlights) its primary, else the chat's one "color"; the bot's messages and
  // the background follow the theme. Text left on Auto is white or near-black,
  // whichever reads better. The CMS works the same thing out for its editor
  // (cbPalette) and the server for its emails (cmsChatPalette).
  var PARTS = ['main', 'accent', 'button', 'buttonText', 'header', 'headerText', 'action', 'actionText', 'visitor', 'visitorText', 'bot', 'botText', 'background', 'link'];
  var THEMES = { light: { bot: '#ffffff', background: '#f4f6fb', text: '#18203a' }, dark: { bot: '#23272e', background: '#121418', text: '#eef0f3' } };
  function palette(cfg, look, theme) {
    look = look || {};
    var C = (cfg.colors && typeof cfg.colors === 'object') ? cfg.colors : {};
    var own = {}; PARTS.forEach(function (k) { own[k] = hex(C[k]); });
    var th = THEMES[theme === 'dark' ? 'dark' : 'light'];
    var base = hex(cfg.color) || DEFAULTS.color.toLowerCase();
    var p = { own: own };
    p.main = own.main || hex(look.secondary) || hex(look.primary) || base;
    p.accent = own.accent || hex(look.primary) || base;
    p.button = own.button || p.main;
    p.header = own.header || p.main;
    p.action = own.action || p.main;
    p.visitor = own.visitor || p.accent;
    p.link = own.link || p.accent;
    p.bot = own.bot || th.bot;
    p.background = own.background || th.background;
    ['button', 'header', 'action', 'visitor'].forEach(function (k) { p[k + 'Text'] = own[k + 'Text'] || onColor(p[k]); });
    p.botText = own.botText || (own.bot ? onColor(p.bot) : th.text);
    return p;
  }

  // ── ICONS ────────────────────────────────────────────────────────────────
  var ICON_CHAT = '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.2 3.6c-.5.4-1.3.1-1.3-.6V16A2.5 2.5 0 0 1 4 13.5z" fill="currentColor"/><circle cx="8.5" cy="9.5" r="1.2" fill="var(--fc-accent)"/><circle cx="12" cy="9.5" r="1.2" fill="var(--fc-accent)"/><circle cx="15.5" cy="9.5" r="1.2" fill="var(--fc-accent)"/></svg>';
  var ICON_CLOSE = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  var ICON_SEND = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M4.5 12h11M11 6.5l5.5 5.5-5.5 5.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>';

  // ── STYLES ───────────────────────────────────────────────────────────────
  // Sizes are in em of the host, which inherits the page's body font-size —
  // so the accessibility widget's text-size steps grow the chat too.
  // The colors are the palette's (above): --fc-launch the chat button, --fc-head
  // the header, --fc-act the send and start buttons, --fc-vis the visitor's
  // messages, --fc-pri links and highlights (the starter buttons, the typing
  // dots, focus rings, the rule under the header). The bot's messages and the
  // background follow the theme unless they're set. Fonts are the page's: body
  // text, the h1 face for the title, the menu links' face for labels.
  function shade(c, f) { var x = rgb(c); return x ? 'rgb(' + x.map(function (v) { return Math.round(v * (1 - f)); }).join(',') + ')' : c; }
  function light(c) { return onColor(c) !== '#ffffff'; }

  // ── HEADER TEXTURES (1.14.186) ───────────────────────────────────────────
  // chat.json "texture": the pattern on the header, in white on a dark header
  // and in black on a light one, fading in from the right (the header's
  // ::before). Dots unless it says otherwise; "none" is a plain header. Every
  // one is CSS or a small SVG tile written here: nothing is loaded. The
  // surfaces (grain, paint, concrete, paper, grunge) are noise the browser
  // draws (SVG filters), split into light and dark flecks so they show on any
  // color. "image" is a picture of the site's own (textureImage), tinted with
  // the header's color unless textureTint is false.
  var TEXTURES = ['dots', 'grid', 'hazard', 'tread', 'brick', 'waves', 'plus', 'pinstripe', 'leaves', 'bubbles',
    'grain', 'paint', 'concrete', 'brushed', 'paper', 'grunge', 'image', 'none'];
  function tile(w, h, body) {
    return 'url("data:image/svg+xml,' + encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='" + w + "' height='" + h + "'>" + body + '</svg>') + '") 0 0/' + w + 'px ' + h + 'px';
  }
  // A surface: the filter's gray result 'g' becomes white flecks where it's lighter than mid (c) and
  // black ones where it's darker, k strong (less of the dark on a light header, where it shows more).
  function surface(w, h, filt, c, k, lightHead) {
    var kw = lightHead ? k * .4 : k, kb = lightHead ? k * .55 : k * .8;
    var r = function (v) { return String(Math.round(v * 1000) / 1000); };
    return tile(w, h, "<filter id='f' x='0' y='0' width='100%' height='100%' color-interpolation-filters='sRGB'>" + filt
      + "<feColorMatrix in='g' result='lt' values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 " + r(kw) + ' 0 0 0 ' + r(-kw * c) + "'/>"
      + "<feColorMatrix in='g' result='dk' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 " + r(-kb) + ' 0 0 0 ' + r(kb * c) + "'/>"
      + "<feMerge><feMergeNode in='dk'/><feMergeNode in='lt'/></feMerge></filter><rect width='100%' height='100%' filter='url(#f)'/>");
  }
  var GRAY = "values='.33 .33 .33 0 0 .33 .33 .33 0 0 .33 .33 .33 0 0 0 0 0 0 1'";
  function noise(type, freq, oct, seed, out) { return "<feTurbulence type='" + type + "' baseFrequency='" + freq + "' numOctaves='" + oct + "' seed='" + seed + "' stitchTiles='stitch' result='" + out + "'/>"; }
  function lit(src, scale, az, el, out) { return "<feDiffuseLighting in='" + src + "' surfaceScale='" + scale + "' lighting-color='#fff' result='" + out + "'><feDistantLight azimuth='" + az + "' elevation='" + el + "'/></feDiffuseLighting>"; }
  function texture(id, lightHead) {
    var col = lightHead ? '#000' : '#fff';
    var a = function (x) { return String(Math.round((lightHead ? x * .45 : x) * 1000) / 1000); };
    var ink = function (x) { return (lightHead ? 'rgba(0,0,0,' : 'rgba(255,255,255,') + a(x) + ')'; };
    var paint = function (x) { return "fill='" + col + "' fill-opacity='" + a(x) + "'"; };
    var line = function (x, w) { return "fill='none' stroke='" + col + "' stroke-opacity='" + a(x) + "' stroke-width='" + w + "' stroke-linecap='round'"; };
    var n = function (v) { return String(Math.round(v * 100) / 100); };
    switch (id) {
      case 'none': return '';
      case 'grid':        // Blueprint: a fine grid with a heavier line every fourth square
        return 'linear-gradient(' + ink(.08) + ' 1px,transparent 1px) -1px -1px/12px 12px,linear-gradient(90deg,' + ink(.08) + ' 1px,transparent 1px) -1px -1px/12px 12px,'
          + 'linear-gradient(' + ink(.16) + ' 1px,transparent 1px) -1px -1px/48px 48px,linear-gradient(90deg,' + ink(.16) + ' 1px,transparent 1px) -1px -1px/48px 48px';
      case 'hazard':      // Caution: wide diagonal stripes
        return 'repeating-linear-gradient(-45deg,' + ink(.11) + ' 0 9px,transparent 9px 18px)';
      case 'tread':       // Tread plate: raised bars, each square turned the other way
        var bar = function (cx, cy, d) { return "<rect x='" + n(cx - 3.3) + "' y='" + n(cy - 1) + "' width='6.6' height='2' rx='1' transform='rotate(" + d + ' ' + cx + ' ' + cy + ")'/>"; };
        return tile(18, 18, '<g ' + paint(.2) + '>' + bar(4.5, 4.5, -45) + bar(13.5, 4.5, 45) + bar(4.5, 13.5, 45) + bar(13.5, 13.5, -45) + '</g>');
      case 'brick':
        return tile(36, 18, "<path d='M0 .5H36M0 9.5H36M9.5 .5V9.5M27.5 .5V9.5M.5 9.5V18M18.5 9.5V18' " + line(.15, 1) + '/>');
      case 'waves':
        return tile(40, 14, "<path d='M0 7Q10 1 20 7T40 7' " + line(.2, 1.3) + '/>');
      case 'plus':
        return tile(24, 24, "<path d='M6 3.5v5M3.5 6h5M18 15.5v5M15.5 18h5' " + line(.22, 1.7) + '/>');
      case 'pinstripe':
        return 'repeating-linear-gradient(90deg,' + ink(.12) + ' 0 1px,transparent 1px 8px)';
      case 'leaves':
        var leaf = function (x, y, d) { return "<g transform='translate(" + x + ' ' + y + ') rotate(' + d + ")'><path d='M0 0C3-3.6 9-3.6 12 0 9 3.6 3 3.6 0 0Z'/><path d='M12 0h2.6' " + line(.17, 1) + '/></g>'; };
        return tile(40, 40, '<g ' + paint(.17) + '>' + leaf(5, 13, -35) + leaf(19, 30, 18) + leaf(27, 4, 62) + '</g>');
      case 'bubbles':
        return tile(64, 52, '<g ' + line(.2, 1.3) + "><circle cx='14' cy='15' r='7'/><circle cx='42' cy='10' r='3.5'/><circle cx='36' cy='36' r='10'/><circle cx='56' cy='29' r='2.5'/><circle cx='9' cy='42' r='4'/></g>"
          + '<g ' + paint(.16) + "><circle cx='26' cy='25' r='1.6'/><circle cx='53' cy='46' r='1.8'/></g>");
      case 'grain':       // film grain: fine, even noise
        return surface(160, 160, noise('fractalNoise', '.8', 3, 2, 't') + "<feColorMatrix in='t' result='g' " + GRAY + '/>', .5, 1.9, lightHead);
      case 'paint':       // a painted wall: rolled-on mottling, lit from the side, with a little grit
        return surface(320, 160, noise('fractalNoise', '.009 .02', 6, 7, 't') + lit('t', 3.2, 235, 42, 'l') + noise('fractalNoise', '.75', 2, 4, 'f')
          + "<feColorMatrix in='l' result='gl' " + GRAY + "/><feColorMatrix in='f' result='gf' " + GRAY + "/><feComposite in='gl' in2='gf' operator='arithmetic' k2='1' k3='.35' k4='-.175' result='g'/>", .62, 1.45, lightHead);
      case 'concrete':    // grit over a mottled slab
        return surface(240, 160, noise('fractalNoise', '.05', 4, 3, 'a') + lit('a', 1.6, 210, 50, 'la') + noise('fractalNoise', '.9', 2, 8, 'b')
          + "<feColorMatrix in='b' result='gb' " + GRAY + "/><feColorMatrix in='la' result='ga' " + GRAY + "/><feBlend in='gb' in2='ga' mode='multiply' result='g'/>", .36, 1.5, lightHead);
      case 'brushed':     // brushed metal: fine streaks running across
        return surface(240, 160, noise('fractalNoise', '.02 .5', 3, 5, 't') + lit('t', 1.2, 45, 62, 'l') + "<feColorMatrix in='l' result='g' " + GRAY + '/>', .78, 1.2, lightHead);
      case 'paper':       // paper: a soft cloudy fibre, barely there
        return surface(240, 160, noise('fractalNoise', '.045', 4, 6, 'a') + lit('a', 1.1, 60, 65, 'la') + noise('fractalNoise', '.12 .9', 2, 3, 'b')
          + "<feColorMatrix in='b' result='gb' " + GRAY + "/><feColorMatrix in='la' result='ga' " + GRAY + "/><feBlend in='gb' in2='ga' mode='multiply' result='g'/>", .4, 1.1, lightHead);
      case 'grunge':      // worn and distressed: hard-edged blotches and specks
        return surface(320, 160, noise('fractalNoise', '.028', 5, 9, 't') + noise('fractalNoise', '.75', 1, 13, 's')
          + "<feColorMatrix in='t' result='gt' " + GRAY + "/><feColorMatrix in='s' result='gs' " + GRAY + "/><feComposite in='gt' in2='gs' operator='arithmetic' k2='2.8' k3='1.2' k4='-1.5' result='m'/>"
          + "<feComponentTransfer in='m' result='g'><feFuncR type='table' tableValues='0 .05 .3 .5 .5 .5 .5 .75 1 1'/><feFuncG type='table' tableValues='0 .05 .3 .5 .5 .5 .5 .75 1 1'/><feFuncB type='table' tableValues='0 .05 .3 .5 .5 .5 .5 .75 1 1'/></feComponentTransfer>", .5, 1.3, lightHead);
      case 'image':       // a picture of the site's own: drawn by css() over the header, not here
        return '';
      default:            // dots: the halftone the header has always had
        return 'radial-gradient(circle,' + ink(.16) + ' 1.1px,transparent 1.5px) 0 0/9px 9px';
    }
  }
  function headBackground(cfg, color) {
    var t = texture(TEXTURES.indexOf(cfg.texture) === -1 ? 'dots' : cfg.texture, light(color));
    return (t ? t + ',' : '') + 'linear-gradient(135deg,var(--fc-head) 0%,var(--fc-head-deep) 100%)';
  }
  // A picture of the site's own on the header (texture "image"): a path in the site (as the CMS
  // saves it, assets/chat/…), or an address; only characters that can't end the url() it goes in.
  function textureUrl(cfg) {
    var u = str(cfg.textureImage);
    if (!u || /["'()\\\s<>]/.test(u) || /(^|\/)\.\.(\/|$)/.test(u)) return '';
    if (/^https?:\/\//i.test(u) || u.charAt(0) === '/') return u;
    return /^[a-z0-9][a-z0-9_.\/-]*\.(jpe?g|png|webp|gif|avif|svg)$/i.test(u) ? ROOT + u : '';
  }
  // Its CSS, for a layer over the header's color (::after here, a span in the CMS): tinted — in grey,
  // its brightness evened out (textureLevel: how bright it is, measured when it was uploaded), its
  // light and dark laid over the color — or as it is.
  function picture(url, tint, level) {
    var b = Math.min(2, Math.max(.5, .5 / (Math.min(.95, Math.max(.05, +level || .5)))));
    return 'background:url("' + url + '") center/cover no-repeat;'
      + (tint ? 'filter:grayscale(1) brightness(' + (Math.round(b * 100) / 100) + ') contrast(1.15);mix-blend-mode:hard-light;opacity:.55' : 'opacity:1');
  }

  function css(cfg, look) {
    var P = palette(cfg, look, cfg.theme), own = P.own;
    var r = cfg.shape === 'square' ? ['6px', '4px', '6px'] : cfg.shape === 'soft' ? ['14px', '12px', '14px'] : ['20px', '18px', '999px'];
    var dark = '--fc-bg:#1b1e24;--fc-wash:#121418;--fc-text:#eef0f3;--fc-muted:#a5adb9;--fc-line:#2b3038;--fc-agent:#23272e;--fc-field:#23272e;--fc-err:#ff8a7a;--fc-shadow:0 28px 70px rgba(0,0,0,.6)';
    var linkDeep = shade(P.link, .35), headLight = light(P.header);
    // the bot's messages and the background, when they're set, win over either theme
    var mine = '';
    if (own.bot) mine += '--fc-agent:' + P.bot + ';--fc-agent-line:' + mix(P.bot, P.botText, .12) + ';';
    if (own.bot || own.botText) mine += '--fc-agent-text:' + P.botText + ';';
    if (own.background) mine += '--fc-wash:' + P.background + ';--fc-wash-muted:' + mix(P.background, onColor(P.background), .62) + ';';
    return ''
      + ':host{all:initial;font-size:inherit}'
      + '.fc{--fc-launch:' + P.button + ';--fc-on-launch:' + P.buttonText + ';'
      + '--fc-head:' + P.header + ';--fc-on-head:' + P.headerText + ';--fc-head-deep:' + shade(P.header, headLight ? .07 : .22) + ';'
      + '--fc-head-hover:' + (light(P.headerText) ? 'rgba(255,255,255,.18)' : 'rgba(0,0,0,.08)') + ';'
      + '--fc-act:' + P.action + ';--fc-on-act:' + P.actionText + ';--fc-vis:' + P.visitor + ';--fc-on-vis:' + P.visitorText + ';'
      + '--fc-pri:' + P.link + ';--fc-on-pri:' + onColor(P.link) + ';--fc-pri-deep:' + linkDeep + ';--fc-on-pri-deep:' + onColor(linkDeep) + ';'
      + '--fc-accent:var(--fc-launch);--fc-r:' + r[0] + ';--fc-br:' + r[1] + ';--fc-lr:' + r[2] + ';--fc-online:#2bd46b;'
      + '--fc-bg:#ffffff;--fc-wash:#f4f6fb;--fc-text:#18203a;--fc-muted:#6b7385;--fc-line:#e4e8f0;--fc-agent:#ffffff;--fc-field:#f4f6fb;--fc-err:#b42318;'
      + '--fc-agent-text:var(--fc-text);--fc-agent-line:var(--fc-line);--fc-wash-muted:var(--fc-muted);'
      + '--fc-shadow:0 28px 70px rgba(15,26,64,.30),0 4px 14px rgba(15,26,64,.12);'
      + 'font-family:var(--fc-font,system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif);font-size:max(14px,1em);line-height:1.45;color:var(--fc-text);-webkit-font-smoothing:antialiased}'
      + '.fc[data-theme="dark"]{' + dark + '}'
      + '@media (prefers-color-scheme:dark){.fc[data-theme="auto"]{' + dark + '}}'
      + (mine ? '.fc.fc-own{' + mine + '}' : '')
      + '.fc *{box-sizing:border-box;font:inherit;color:inherit;margin:0}'
      + '.fc-sr{position:absolute!important;width:1px;height:1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}'
      // launcher: a pill (photo + label) or a round button (photo or chat icon)
      + '.fc-launch{position:fixed;z-index:2147483500;display:flex;align-items:center;justify-content:center;gap:.6em;padding:.95em 1.2em;border:0;border-radius:var(--fc-lr);background:var(--fc-launch);color:var(--fc-on-launch);cursor:pointer;'
      + 'box-shadow:0 10px 28px rgba(16,24,40,.30),0 2px 6px rgba(16,24,40,.18);transition:transform .15s ease,box-shadow .15s ease}'
      + '.fc[data-launcher="icon"] .fc-launch{width:3.5em;height:3.5em;padding:0;border-radius:50%}'
      + '.fc[data-launcher="icon"] .fc-launch-text{display:none}'
      + '.fc-launch.fc-has-av{padding:.32em 1.25em .32em .32em}'
      + '.fc[data-launcher="icon"] .fc-launch.fc-has-av{padding:.28em}'
      + '.fc-launch.fc-has-av svg{display:none}'
      + '.fc-launch-av{width:2.7em;height:2.7em;border-radius:50%;object-fit:cover;flex:none;background:#fff;box-shadow:0 0 0 2px #fff}'
      + '.fc[data-launcher="icon"] .fc-launch-av{width:100%;height:100%}'
      + '.fc-launch.fc-has-av::after{content:"";position:absolute;left:2.38em;bottom:.4em;width:.72em;height:.72em;border-radius:50%;background:var(--fc-online);box-shadow:0 0 0 2px var(--fc-launch);animation:fc-pulse 2.4s ease-out infinite}'
      + '.fc[data-launcher="icon"] .fc-launch.fc-has-av::after{left:auto;right:.1em;bottom:.1em}'
      + '@keyframes fc-pulse{0%{box-shadow:0 0 0 2px var(--fc-launch),0 0 0 2px rgba(43,212,107,.55)}70%{box-shadow:0 0 0 2px var(--fc-launch),0 0 0 9px rgba(43,212,107,0)}100%{box-shadow:0 0 0 2px var(--fc-launch),0 0 0 2px rgba(43,212,107,0)}}'
      + '.fc-launch-text{font-family:var(--fc-font-label,inherit);font-weight:600;font-size:1.02em;letter-spacing:var(--fc-label-ls,.02em);text-transform:var(--fc-label-tt,none);white-space:nowrap}'
      + '.fc-launch:hover{transform:translateY(-1px);box-shadow:0 14px 32px rgba(16,24,40,.36),0 2px 6px rgba(16,24,40,.18)}'
      + '.fc-launch svg{flex:none}'
      + '.fc-badge{position:absolute;top:-.3em;right:-.3em;min-width:1.4em;height:1.4em;padding:0 .35em;border-radius:999px;background:var(--fc-pri-deep);color:var(--fc-on-pri-deep);font-size:.75em;font-weight:700;line-height:1.4em;text-align:center;box-shadow:0 0 0 2px #fff}'
      // panel
      + '.fc-panel{position:fixed;z-index:2147483500;display:flex;flex-direction:column;width:min(24em,calc(100vw - 24px));height:min(36em,calc(100vh - 110px));background:var(--fc-wash);color:var(--fc-text);border-radius:var(--fc-r);box-shadow:var(--fc-shadow);overflow:hidden;border:0}'
      + '.fc-panel[hidden],.fc [hidden]{display:none!important}'
      // header: its color with its texture fading in, a rule in the links' color underneath
      + '.fc-head{position:relative;display:flex;align-items:center;gap:.85em;padding:1.05em .8em 1.05em 1.05em;color:var(--fc-on-head);'
      + 'background:' + headBackground(cfg, P.header) + ';border-bottom:4px solid var(--fc-pri-deep)}'
      + '.fc-head::before{content:"";position:absolute;inset:0;background:linear-gradient(90deg,var(--fc-head) 0%,var(--fc-head) 25%,transparent 75%);opacity:.92;pointer-events:none}'
      + '.fc-head>*{position:relative}'
      // a picture of the site's own, under the fade and the text, blended only with the header
      + (cfg.texture === 'image' && textureUrl(cfg) ? '.fc-head{isolation:isolate}.fc-head::after{content:"";position:absolute;inset:0;z-index:-1;pointer-events:none;'
        + picture(textureUrl(cfg), cfg.textureTint !== false, cfg.textureLevel) + '}' : '')
      + '.fc-avatar{width:3.1em;height:3.1em;border-radius:50%;object-fit:cover;flex:none;background:#fff;box-shadow:0 0 0 2.5px #fff,0 4px 12px rgba(0,0,0,.25)}'
      + '.fc-online{position:absolute;left:calc(1.05em + 2.35em);top:calc(50% + .62em);width:.78em;height:.78em;border-radius:50%;background:var(--fc-online);box-shadow:0 0 0 2.5px var(--fc-head-deep)}'
      + '.fc-head-text{flex:1;min-width:0}'
      + '.fc-title{font-family:var(--fc-font-title,inherit);font-style:normal;font-weight:var(--fc-title-weight,700);font-size:1.5em;line-height:1.05;letter-spacing:.01em}'
      + '.fc-sub{font-size:.8em;opacity:.95;margin-top:.3em;font-weight:600}'
      + '.fc-x{flex:none;display:flex;align-items:center;justify-content:center;width:2.25em;height:2.25em;border:0;border-radius:50%;background:transparent;color:inherit;cursor:pointer}'
      + '.fc-x:hover{background:var(--fc-head-hover)}'
      // conversation
      + '.fc-body{flex:1;overflow-y:auto;padding:1em .9em .8em;display:flex;flex-direction:column;gap:.6em;overscroll-behavior:contain}'
      + '.fc-log{list-style:none;padding:0;display:flex;flex-direction:column;gap:.45em}'
      + '.fc-legal-chat{text-align:center;font-size:.7em;color:var(--fc-wash-muted);margin:-.2em 0 .2em}'
      + '.fc-msg{position:relative;max-width:85%;padding:.62em .9em;border-radius:var(--fc-br);white-space:pre-wrap;overflow-wrap:anywhere;font-size:.94em;line-height:1.45}'
      + '.fc-msg a{color:inherit;text-decoration:underline}'
      + '.fc-agent{align-self:flex-start;background:var(--fc-agent);color:var(--fc-agent-text);border:1px solid var(--fc-agent-line);border-bottom-left-radius:5px;box-shadow:0 1px 2px rgba(16,24,40,.05)}'
      + '.fc-msg.fc-agent a{color:var(--fc-pri);font-weight:600}'
      + '.fc-visitor{align-self:flex-end;background:var(--fc-vis);color:var(--fc-on-vis);border-bottom-right-radius:5px;box-shadow:0 2px 6px rgba(16,24,40,.18)}'
      + '.fc-visitor.fc-pending{opacity:.72}'
      + '.fc-visitor.fc-failed{opacity:1;outline:2px solid var(--fc-err);outline-offset:1px}'
      // the avatar beside the bot's messages (the last one in a run shows it)
      + '.fc-has-avatar .fc-agent,.fc-has-avatar .fc-typing{margin-left:2.5em;max-width:calc(85% - 1em)}'
      + '.fc-has-avatar .fc-agent::before,.fc-has-avatar .fc-typing::before{content:"";position:absolute;left:-2.5em;bottom:0;width:2em;height:2em;border-radius:50%;background:#fff var(--fc-avatar-img) center/cover no-repeat;box-shadow:0 0 0 1.5px #fff,0 1px 4px rgba(16,24,40,.18)}'
      + '.fc-has-avatar .fc-agent:has(+ .fc-agent)::before,.fc-has-avatar .fc-agent:has(+ .fc-typing)::before{visibility:hidden}'
      + '.fc-note{align-self:center;max-width:92%;text-align:center;font-size:.82em;color:var(--fc-wash-muted);padding:.2em .4em}'
      + '.fc-note button{border:0;background:none;color:var(--fc-pri);font-weight:600;cursor:pointer;text-decoration:underline;padding:0}'
      + '.fc-typing{position:relative;align-self:flex-start;display:flex;gap:.3em;padding:.75em .9em;background:var(--fc-agent);border:1px solid var(--fc-agent-line);border-radius:var(--fc-br);border-bottom-left-radius:5px}'
      + '.fc-typing i{width:.45em;height:.45em;border-radius:50%;background:var(--fc-pri);animation:fc-b 1.2s infinite ease-in-out}'
      + '.fc-typing i:nth-child(2){animation-delay:.15s}.fc-typing i:nth-child(3){animation-delay:.3s}'
      + '@keyframes fc-b{0%,80%,100%{transform:translateY(0);opacity:.45}40%{transform:translateY(-.3em);opacity:1}}'
      // starter buttons under the welcome
      + '.fc-chips{list-style:none;display:flex;flex-wrap:wrap;gap:.4em;margin:.15em 0 0}'
      + '.fc-has-avatar .fc-chips{margin-left:2.5em}'
      + '.fc-chip{border:1.5px solid var(--fc-pri);border-radius:999px;padding:.42em .85em;background:var(--fc-bg);color:var(--fc-pri);font-size:.84em;font-weight:600;line-height:1.25;cursor:pointer;transition:background .15s ease,color .15s ease,transform .15s ease}'
      + '.fc-chip:hover{background:var(--fc-pri);color:var(--fc-on-pri);transform:translateY(-1px)}'
      // the optional start form
      + '.fc-start{display:flex;flex-direction:column;gap:.65em;padding:.9em;border:1px solid var(--fc-line);border-radius:var(--fc-br);background:var(--fc-bg)}'
      + '.fc-start-h{font-weight:700;font-size:.95em}'
      + '.fc-f{display:flex;flex-direction:column;gap:.25em}'
      + '.fc-f label{font-size:.8em;font-weight:600;color:var(--fc-muted)}'
      + '.fc-f input,.fc-f textarea,.fc-compose textarea{width:100%;padding:.6em .8em;border:1.5px solid var(--fc-line);border-radius:calc(var(--fc-br) * .6);background:var(--fc-field);color:var(--fc-text);font-size:.95em;outline:none}'
      + '.fc-f textarea{resize:vertical;min-height:4.5em}'
      + '.fc-f input:focus,.fc-f textarea:focus,.fc-compose textarea:focus{background:var(--fc-bg);border-color:var(--fc-pri);box-shadow:0 0 0 3px color-mix(in srgb,var(--fc-pri) 18%,transparent)}'
      + '.fc-f [aria-invalid="true"]{border-color:var(--fc-err)}'
      + '.fc-hp{position:absolute!important;left:-9999px!important;width:1px;height:1px;overflow:hidden}'
      + '.fc-go{border:0;border-radius:calc(var(--fc-br) * .6);padding:.75em 1em;background:var(--fc-act);color:var(--fc-on-act);font-family:var(--fc-font-label,inherit);text-transform:var(--fc-label-tt,none);letter-spacing:var(--fc-label-ls,.02em);font-weight:700;cursor:pointer}'
      + '.fc-go[disabled]{opacity:.6;cursor:default}'
      + '.fc-err{font-size:.82em;color:var(--fc-err)}'
      + '.fc-legal{font-size:.75em;color:var(--fc-muted)}'
      + '.fc-legal.fc-legal-chat{color:var(--fc-wash-muted)}'
      + '.fc-legal a{color:inherit}'
      // composer
      + '.fc-compose{display:flex;align-items:center;gap:.55em;padding:.7em .75em .75em;border-top:1px solid var(--fc-line);background:var(--fc-bg)}'
      + '.fc-compose textarea{flex:1;resize:none;max-height:7.5em;line-height:1.4;border-radius:22px;padding:.68em 1.05em;border-color:transparent;overflow-y:hidden;scrollbar-width:thin}'
      + '.fc-send{flex:none;display:flex;align-items:center;justify-content:center;width:2.75em;height:2.75em;border:0;border-radius:50%;background:var(--fc-act);color:var(--fc-on-act);cursor:pointer;box-shadow:0 4px 12px rgba(16,24,40,.22);transition:transform .15s ease,opacity .15s ease}'
      + '.fc-send:not([disabled]):hover{transform:scale(1.06)}'
      + '.fc-send[disabled]{opacity:.5;cursor:default}'
      + '.fc button:focus-visible,.fc a:focus-visible{outline:3px solid var(--fc-pri);outline-offset:2px}'
      + '.fc-head .fc-x:focus-visible{outline-color:var(--fc-on-head)}'
      + '.fc-launch:focus-visible{outline:3px solid var(--fc-text);outline-offset:3px}'
      + '@media (max-width:480px){.fc-panel.fc-live{inset:0!important;width:100%!important;height:100%!important;max-height:none!important;border-radius:0;border:0}'
      + '.fc-live .fc-head{padding-top:calc(1.05em + env(safe-area-inset-top,0px))}'
      + '.fc-live .fc-online{top:calc(50% + .62em + env(safe-area-inset-top,0px) / 2)}'
      + '.fc-live .fc-compose{padding-bottom:calc(.75em + env(safe-area-inset-bottom,0px))}}'
      + '@media (prefers-reduced-motion:reduce){.fc *,.fc-launch::after{transition:none!important;animation:none!important}}'
      + '.fc-preview .fc-launch,.fc-preview .fc-panel{position:absolute}'
      + '.fc-preview .fc-panel{width:min(24em,calc(100% - 40px))}'
      // in the CMS a click on a part of the preview opens its color
      + '.fc-preview .fc-head,.fc-preview .fc-body,.fc-preview .fc-msg a{cursor:pointer}';
  }
  // The site's look: its brand colors (CSS variables on the page) and fonts (the
  // computed faces of its body, h1 and menu links). The CMS preview passes them in instead.
  function siteLook(cfg) {
    var look = { primary: '', secondary: '', body: '', title: '', label: '', labelTt: '', labelLs: '', titleWeight: '' };
    try {
      var cs = getComputedStyle(document.documentElement);
      var v = function (names) { for (var i = 0; i < names.length; i++) { var x = (cs.getPropertyValue(names[i]) || '').trim(); if (rgb(x)) return x; } return ''; };
      look.primary = v(['--brand-color-primary', '--brand-primary']);
      look.secondary = v(['--brand-color-secondary', '--brand-secondary']) || look.primary;
      if (cfg.font !== 'system') {
        look.body = getComputedStyle(document.body).fontFamily || '';
        // the title in the h1 face; labels in the face of the site's menu links (else its
        // buttons, else its h2), which is where a brand's label style usually lives
        var h1 = document.querySelector('h1');
        var lab = document.querySelector('nav a') || document.querySelector('.btn, [class*="button"], button') || document.querySelector('h2') || document.querySelector('h3');
        if (h1) { var c1 = getComputedStyle(h1); look.title = c1.fontFamily; look.titleWeight = c1.fontWeight; }
        if (lab) { var c2 = getComputedStyle(lab); look.label = c2.fontFamily; look.labelTt = c2.textTransform; look.labelLs = c2.letterSpacing; }
        if (!look.title) look.title = look.label;
      }
    } catch (e) {}
    return look;
  }

  // ── TEXT → DOM (links made clickable, nothing else interpreted) ───────────
  function textInto(el, text) {
    var re = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/g, last = 0, m;
    text = String(text || '');
    while ((m = re.exec(text))) {
      if (m.index > last) el.appendChild(document.createTextNode(text.slice(last, m.index)));
      var a = document.createElement('a'); a.href = m[1]; a.textContent = m[1]; a.target = '_blank'; a.rel = 'noopener noreferrer';
      el.appendChild(a); last = m.index + m[1].length;
    }
    if (last < text.length) el.appendChild(document.createTextNode(text.slice(last)));
  }

  // ── WIDGET ───────────────────────────────────────────────────────────────
  function build(cfg, mount, opts) {
    opts = opts || {};
    var preview = !!opts.preview;
    var right = String(cfg.position || '').indexOf('left') === -1;
    var host = document.createElement('div');
    if (!preview) host.id = 'fourge-chat';
    // Inline, so page CSS aimed at body's children can't reach the host box;
    // font-size stays inherited for the accessibility widget's text steps.
    host.style.cssText = preview ? 'position:absolute;inset:0;font-size:inherit;' : 'all:initial;font-size:inherit;';
    mount.appendChild(host);
    var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    var look = merge(siteLook(cfg), opts.look || {});
    var st = document.createElement('style'); st.textContent = css(cfg, look); root.appendChild(st);
    // the skin is drawn inside the shadow root (page CSS can't reach in);
    // the widget stays invisible until it has loaded, so it never flashes unstyled.
    var skin = str(cfg.stylesheet), skinLink = null;
    if (/^(https?:\/\/|\/)/i.test(skin)) {
      skinLink = document.createElement('link'); skinLink.rel = 'stylesheet'; skinLink.href = skin; root.appendChild(skinLink);
    }

    var wrap = document.createElement('div');
    wrap.className = 'fc fc-own' + (preview ? ' fc-preview' : '');
    wrap.setAttribute('data-theme', ['dark', 'auto'].indexOf(cfg.theme) !== -1 ? cfg.theme : 'light');
    wrap.setAttribute('data-launcher', cfg.launcher === 'pill' ? 'pill' : 'icon');
    if (cfg.font !== 'system') {
      var setv = function (k, v) { if (v) wrap.style.setProperty(k, v); };
      setv('--fc-font', look.body); setv('--fc-font-title', look.title); setv('--fc-font-label', look.label);
      setv('--fc-title-weight', look.titleWeight); setv('--fc-label-tt', look.labelTt); setv('--fc-label-ls', look.labelLs);
    }
    var side = right ? 'right' : 'left';
    var title = str(cfg.title, DEFAULTS.title), label = str(cfg.launcherText, DEFAULTS.launcherText);
    wrap.innerHTML = ''
      + '<button type="button" class="fc-launch" aria-expanded="false" aria-controls="fc-panel" style="' + side + ':20px;bottom:20px">'
      +   ICON_CHAT + '<span class="fc-launch-text"></span><span class="fc-badge" hidden></span></button>'
      + '<section class="fc-panel' + (preview ? '' : ' fc-live') + '" id="fc-panel" role="dialog" aria-modal="false" aria-labelledby="fc-title" hidden style="' + side + ':20px;bottom:88px">'
      +   '<header class="fc-head"><img class="fc-avatar" alt="" hidden><div class="fc-head-text"><h2 class="fc-title" id="fc-title"></h2><p class="fc-sub"></p></div>'
      +   '<button type="button" class="fc-x" aria-label="Close chat">' + ICON_CLOSE + '</button></header>'
      +   '<div class="fc-body"><ol class="fc-log" role="log" aria-live="polite" aria-relevant="additions"></ol>'
      +   '<form class="fc-start" novalidate hidden>'
      +     '<p class="fc-start-h">Tell us who you are and we\'ll get right to it.</p>'
      +     '<div class="fc-f"><label for="fc-name">Name</label><input id="fc-name" name="name" autocomplete="name" maxlength="80" required></div>'
      +     '<div class="fc-f"><label for="fc-email">Email</label><input id="fc-email" name="email" type="email" autocomplete="email" maxlength="160" required></div>'
      +     '<div class="fc-f fc-phone" hidden><label for="fc-phone">Phone (optional)</label><input id="fc-phone" name="phone" type="tel" autocomplete="tel" maxlength="32"></div>'
      +     '<div class="fc-f"><label for="fc-first">How can we help?</label><textarea id="fc-first" name="message" rows="3" maxlength="1000" required></textarea></div>'
      +     '<div class="fc-hp" aria-hidden="true"><label for="fc-website">Leave this empty</label><input id="fc-website" name="website" tabindex="-1" autocomplete="off"></div>'
      +     '<p class="fc-err" role="alert" hidden></p>'
      +     '<button type="submit" class="fc-go"></button>'
      +     '<p class="fc-legal" hidden></p>'
      +   '</form></div>'
      +   '<form class="fc-compose" hidden><label class="fc-sr" for="fc-input">Message</label>'
      +     '<textarea id="fc-input" rows="1" maxlength="1000" placeholder="Type your message…"></textarea>'
      +     '<button type="submit" class="fc-send" aria-label="Send message">' + ICON_SEND + '</button></form>'
      + '</section>';
    root.appendChild(wrap);
    if (skinLink) {
      wrap.style.visibility = 'hidden';
      var shown = false, show = function () { if (!shown) { shown = true; wrap.style.visibility = ''; } };
      skinLink.onload = show; skinLink.onerror = show; setTimeout(show, 3000);
    }
    var noForm = cfg.askInfo === false;

    var q = function (s) { return wrap.querySelector(s); };
    var launch = q('.fc-launch'), panel = q('.fc-panel'), log = q('.fc-log'), badge = q('.fc-badge');
    var start = q('.fc-start'), compose = q('.fc-compose'), input = q('#fc-input'), sendBtn = q('.fc-send');
    var errEl = q('.fc-err'), goBtn = q('.fc-go'), body = q('.fc-body');
    launch.setAttribute('aria-label', label);
    q('.fc-launch-text').textContent = label;
    q('.fc-title').textContent = title;
    q('.fc-sub').textContent = str(cfg.subtitle);
    if (!str(cfg.subtitle)) q('.fc-sub').hidden = true;
    goBtn.textContent = str(cfg.startButton, DEFAULTS.startButton);
    if (cfg.askPhone) q('.fc-phone').hidden = false;
    var av = q('.fc-avatar');
    if (/^(https?:\/\/|\/)/i.test(str(cfg.avatar))) { av.src = str(cfg.avatar); av.hidden = false; }
    if (!av.hidden) { wrap.classList.add('fc-has-avatar'); wrap.style.setProperty('--fc-avatar-img', 'url("' + av.src.replace(/["\\\n]/g, '') + '")'); }
    if (/^(https?:\/\/|\/)/i.test(str(cfg.privacyUrl))) {
      var legal = q('.fc-legal'); legal.hidden = false;
      legal.appendChild(document.createTextNode('By chatting, you agree to our '));
      var pa = document.createElement('a'); pa.href = str(cfg.privacyUrl); pa.target = '_blank'; pa.rel = 'noopener'; pa.textContent = 'privacy policy';
      legal.appendChild(pa); legal.appendChild(document.createTextNode('.'));
      if (noForm) { legal.classList.add('fc-legal-chat'); body.insertBefore(legal, body.firstChild); }   // no form to hold it
    }
    // the avatar on the launcher, the message box's hint, an "online" dot.
    if (cfg.launcherAvatar && !av.hidden) {
      var lav = document.createElement('img'); lav.className = 'fc-launch-av'; lav.alt = ''; lav.src = av.src;
      launch.insertBefore(lav, launch.firstChild); launch.classList.add('fc-has-av');
    }
    input.placeholder = str(cfg.placeholder, DEFAULTS.placeholder);
    if (!av.hidden) { var dot = document.createElement('i'); dot.className = 'fc-online'; dot.setAttribute('aria-hidden', 'true'); av.insertAdjacentElement('afterend', dot); }

    var state = preview ? {} : load();  // { sid, open } — the CMS preview starts from nothing
    var rendered = {};                  // server message id → true
    var unread = 0, isOpen = false, timer = null, fastUntil = 0, waiting = false, waitNoted = false, busy = false, primed = false;
    // A reply still on its way when the visitor moved to another page.
    if (state.sid && +state.waitUntil > Date.now()) { waiting = true; fastUntil = +state.waitUntil; }

    function scrollDown() { body.scrollTop = body.scrollHeight; }
    function bubble(from, text, cls) {
      var li = document.createElement('li');
      li.className = 'fc-msg ' + (from === 'visitor' ? 'fc-visitor' : 'fc-agent') + (cls ? ' ' + cls : '');
      var who = document.createElement('span'); who.className = 'fc-sr'; who.textContent = from === 'visitor' ? 'You: ' : title + ': ';
      li.appendChild(who); textInto(li, text);
      log.appendChild(li); scrollDown();
      return li;
    }
    function note(text, actionLabel, action) {
      var li = document.createElement('li'); li.className = 'fc-note'; li.textContent = text;
      if (actionLabel) {
        li.appendChild(document.createTextNode(' '));
        var b = document.createElement('button'); b.type = 'button'; b.textContent = actionLabel; b.onclick = action; li.appendChild(b);
      }
      log.appendChild(li); scrollDown(); return li;
    }
    var typingEl = null;
    function typing(on) {
      if (on && !typingEl) {
        typingEl = document.createElement('li'); typingEl.className = 'fc-typing'; typingEl.setAttribute('aria-label', title + ' is typing');
        typingEl.innerHTML = '<i></i><i></i><i></i>'; log.appendChild(typingEl); scrollDown();
      } else if (!on && typingEl) { typingEl.remove(); typingEl = null; }
    }
    function setBadge() { badge.hidden = !unread; badge.textContent = unread > 9 ? '9+' : String(unread); launch.setAttribute('aria-label', label + (unread ? ' — ' + unread + ' new' : '')); }
    function welcome() { if (str(cfg.welcome)) bubble('agent', str(cfg.welcome), 'fc-welcome'); chips(); }
    // starter chips under the welcome, until the visitor says something.
    var chipsEl = null;
    function chips() {
      if (chipsEl) { chipsEl.remove(); chipsEl = null; }
      var list = Array.isArray(cfg.quickReplies) ? cfg.quickReplies.map(function (s) { return str(s); }).filter(Boolean).slice(0, 4) : [];
      if (!list.length || state.sid) return;
      chipsEl = document.createElement('li'); chipsEl.className = 'fc-chips';
      list.forEach(function (t) {
        var b = document.createElement('button'); b.type = 'button'; b.className = 'fc-chip'; b.textContent = t;
        b.onclick = function () {
          if (preview) return;
          if (noForm) { input.value = t; submitCompose(); }
          else { var m = start.elements.message; if (m) { m.value = t; } var n = q('#fc-name'); if (n) n.focus(); }
        };
        chipsEl.appendChild(b);
      });
      log.appendChild(chipsEl); scrollDown();
    }
    function dropChips() { if (chipsEl) { chipsEl.remove(); chipsEl = null; } }

    // ── open / close ──
    function open(focus) {
      isOpen = true; panel.hidden = false; launch.setAttribute('aria-expanded', 'true');
      unread = 0; setBadge(); place();
      if (!preview && window.matchMedia && window.matchMedia('(max-width:480px)').matches) launch.hidden = true;
      if (!preview) { state.open = true; save(state); }
      showMode();
      if (focus !== false) setTimeout(function () { var f = (state.sid || noForm) ? input : q('#fc-name'); if (f) f.focus(); }, 30);
      if (state.sid) poll();
    }
    function close() {
      isOpen = false; panel.hidden = true; launch.hidden = false; launch.setAttribute('aria-expanded', 'false');
      if (!preview) { state.open = false; save(state); }
      launch.focus();
    }
    function showMode() { start.hidden = noForm || !!state.sid; compose.hidden = !noForm && !state.sid; }
    launch.addEventListener('click', function () { isOpen ? close() : open(); });
    q('.fc-x').addEventListener('click', close);
    wrap.addEventListener('keydown', function (e) { if (e.key === 'Escape' && isOpen) { e.preventDefault(); close(); } });

    // ── network ──
    function api(action, data) {
      data = data || {}; data.action = action;
      return fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), credentials: 'omit' })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j = j || {}; j.status = r.status; return j; }); },
              function () { return { ok: false, offline: true, error: 'You seem to be offline. Check your connection and try again.' }; });
    }
    function recaptcha() {
      return new Promise(function (resolve) {
        try {
          var s = document.querySelector('script[src*="recaptcha/api.js"]');
          var m = s && /[?&]render=([^&#]+)/.exec(s.src);
          var g = window.grecaptcha;
          if (!m || m[1] === 'explicit' || !g || !g.ready) return resolve('');
          var done = false, t = setTimeout(function () { if (!done) { done = true; resolve(''); } }, 4000);
          g.ready(function () {
            g.execute(decodeURIComponent(m[1]), { action: 'chat_start' }).then(
              function (tok) { if (!done) { done = true; clearTimeout(t); resolve(tok || ''); } },
              function () { if (!done) { done = true; clearTimeout(t); resolve(''); } });
          });
        } catch (e) { resolve(''); }
      });
    }

    function schedule(ms) {
      clearTimeout(timer); timer = null;
      if (!state.sid) return;
      var now = Date.now();
      if (waiting && now > fastUntil) {
        waiting = false; typing(false);
        if (!waitNoted && str(cfg.noReplyText)) { waitNoted = true; note(str(cfg.noReplyText)); }
      }
      var delay = ms || (now < fastUntil ? FAST_MS : (isOpen ? SLOW_MS : 0));
      if (!delay) return;                                   // closed and not waiting on a reply: rest
      if (document.visibilityState === 'hidden') delay = Math.max(delay, 30000);
      timer = setTimeout(poll, delay);
    }
    function poll() {
      if (!state.sid || busy) return;
      busy = true;
      api('chat_poll', { sid: state.sid }).then(function (j) {
        busy = false;
        if (j.expired) { ended(); return; }
        if (j.ok && j.messages) take(j.messages);
        schedule(j.wait ? j.wait * 1000 : 0);
      });
    }
    // Show what the server has: visitor messages already on screen (sent from
    // here) are matched by text, everything else is appended in order.
    function take(list) {
      var gotReply = false;
      list.forEach(function (m) {
        if (!m || !m.id || rendered[m.id]) return;
        rendered[m.id] = true;
        if (m.from === 'visitor') {
          var pend = local(m.text);
          if (pend) { pend.classList.remove('fc-pending'); pend.setAttribute('data-id', m.id); return; }
          var li = bubble('visitor', m.text); li.setAttribute('data-id', m.id);
          return;
        }
        if (typingEl) { typingEl.remove(); typingEl = null; }
        var a = bubble('agent', m.text); a.setAttribute('data-id', m.id);
        (m.files || []).forEach(function (u) { var fl = document.createElement('a'); fl.href = u; fl.target = '_blank'; fl.rel = 'noopener noreferrer'; fl.textContent = 'Attachment'; a.appendChild(document.createTextNode('\n')); a.appendChild(fl); });
        gotReply = true;
        if (!isOpen && primed) { unread++; setBadge(); }   // what was already there when the page loaded isn't "new"
      });
      primed = true;
      if (gotReply && waiting) { waiting = false; typing(false); fastUntil = Date.now() + 15000; state.waitUntil = 0; save(state); }
      if (waiting) typing(true);
    }
    // A message sent from this page that the server hasn't confirmed yet.
    function local(text) {
      var els = log.querySelectorAll('.fc-visitor:not([data-id])');
      for (var i = 0; i < els.length; i++) if (els[i].getAttribute('data-text') === text) return els[i];
      return null;
    }
    function ended() {
      clearTimeout(timer); typing(false); waiting = false;
      state.sid = ''; save(state); showMode();
      note('This chat has ended.', 'Start a new chat', function () { log.innerHTML = ''; rendered = {}; welcome(); showMode(); var f = noForm ? input : q('#fc-name'); if (f) f.focus(); });
    }

    function send(text, li) {
      dropChips();
      li = li || bubble('visitor', text, 'fc-pending');
      li.setAttribute('data-text', text);
      li.classList.remove('fc-failed'); li.classList.add('fc-pending');
      // the dots show at once: the server may write the reply before it answers (1.14.170)
      waiting = true; waitNoted = false; fastUntil = Date.now() + WAIT_MS; typing(true);
      return api('chat_send', { sid: state.sid, message: text }).then(function (j) {
        if (j.expired) { li.remove(); ended(); return false; }
        if (!j.ok) {
          waiting = false; typing(false);
          li.classList.remove('fc-pending'); li.classList.add('fc-failed');
          note(j.error || 'Your message didn\'t go through.', 'Try again', function (ev) { ev.target.parentNode.remove(); send(text, li); });
          return false;
        }
        li.classList.remove('fc-pending'); li.classList.add('fc-sent');
        state.waitUntil = fastUntil; save(state);
        typing(true); schedule(250);   // the reply may already be there
        return true;
      });
    }

    // ── start form ──
    function fieldErr(name, msg) {
      ['name', 'email', 'phone', 'message'].forEach(function (n) { var f = start.elements[n]; if (f) f.removeAttribute('aria-invalid'); });
      errEl.hidden = !msg; errEl.textContent = msg || '';
      var f = name && start.elements[name];
      if (f) { f.setAttribute('aria-invalid', 'true'); f.focus(); }
    }
    start.addEventListener('submit', function (e) {
      e.preventDefault();
      if (preview) return;
      var name = start.elements.name.value.trim(), email = start.elements.email.value.trim();
      var phone = start.elements.phone.value.trim(), first = start.elements.message.value.trim();
      if (!name) return fieldErr('name', 'Please enter your name.');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fieldErr('email', 'Please enter a valid email address.');
      if (!first) return fieldErr('message', 'Tell us how we can help.');
      fieldErr('', '');
      goBtn.disabled = true; goBtn.textContent = 'Starting…';
      recaptcha().then(function (tok) {
        return api('chat_start', { name: name, email: email, phone: phone, website: start.elements.website.value, recaptcha: tok, page: location.href });
      }).then(function (j) {
        goBtn.disabled = false; goBtn.textContent = str(cfg.startButton, DEFAULTS.startButton);
        if (!j.ok || !j.sid) { fieldErr(j.field || '', j.error || 'The chat could not start. Please try again.'); return; }
        state.sid = j.sid; state.open = true; save(state);
        start.reset(); showMode();
        send(first);
        setTimeout(function () { input.focus(); }, 30);
      });
    });

    // ── composer ──
    // count the border too (box-sizing is border-box), and only scroll past the cap —
    // otherwise the box ends up a few pixels short and shows a scrollbar for one line of text.
    function grow() {
      input.style.height = 'auto';
      var edge = input.offsetHeight - input.clientHeight, h = input.scrollHeight + edge;
      input.style.height = Math.min(h, 120) + 'px';
      input.style.overflowY = h > 120 ? 'auto' : 'hidden';
    }
    input.addEventListener('input', grow);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); compose.requestSubmit ? compose.requestSubmit() : compose.dispatchEvent(new Event('submit', { cancelable: true })); }
    });
    compose.addEventListener('submit', function (e) {
      e.preventDefault();
      if (preview) return;
      submitCompose();
    });
    function submitCompose() {
      var text = input.value.trim();
      if (!text) return;
      if (!state.sid) {
        if (!noForm) return;
        input.value = ''; grow();
        queueFirst(text);
        return;
      }
      input.value = ''; grow();
      sendBtn.disabled = true;
      send(text).then(function () { sendBtn.disabled = false; });
    }

    // ── a chat that starts with its first message (no form) ──
    // The chat is opened on the first message; anything typed while it opens
    // waits its turn, so it all lands in the same conversation, in order.
    var queued = null;   // [{text, li}] while chat_start is out
    function queueFirst(text) {
      dropChips();
      var li = bubble('visitor', text, 'fc-pending'); li.setAttribute('data-text', text);
      if (queued) { queued.push({ text: text, li: li }); return; }
      queued = [{ text: text, li: li }];
      recaptcha().then(function (tok) {
        return api('chat_start', { website: '', recaptcha: tok, page: location.href });
      }).then(function (j) {
        var items = queued; queued = null;
        if (!j.ok || !j.sid) {
          items.forEach(function (it) { it.li.classList.remove('fc-pending'); it.li.classList.add('fc-failed'); });
          note(j.error || 'The chat could not start. Please try again.', 'Try again', function (ev) {
            ev.target.parentNode.remove();
            items.forEach(function (it) { it.li.remove(); });
            items.forEach(function (it) { queueFirst(it.text); });
          });
          return;
        }
        state.sid = j.sid; state.open = true; save(state);
        var chain = Promise.resolve();
        items.forEach(function (it) { chain = chain.then(function () { return send(it.text, it.li); }); });
      });
    }

    // ── transcripts (and leads, 1.14.174) ──
    // Leaving the site (not just moving to another of its pages) tells the server the
    // chat is over, so its transcript (and its lead, when the site sends leads on) goes
    // out now; and now and then any page view asks the server to send those of chats
    // that have gone quiet.
    function beacon(action, data) {
      data = data || {}; data.action = action;
      var payload = JSON.stringify(data);
      try { if (navigator.sendBeacon && navigator.sendBeacon(API_URL, new Blob([payload], { type: 'application/json' }))) return; } catch (e) {}
      try { fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, credentials: 'omit', keepalive: true }); } catch (e) {}
    }
    var staying = 0;   // when the visitor last clicked a link to, or sent a form on, this site
    if (!preview && (cfg.transcripts === true || cfg.leads === true)) {
      document.addEventListener('click', function (e) {
        var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
        if (!a || e.defaultPrevented || e.button > 0 || e.metaKey || e.ctrlKey || e.shiftKey || (a.target && a.target !== '_self')) return;
        if (a.origin === location.origin) staying = Date.now();
      }, true);
      document.addEventListener('submit', function () { staying = Date.now(); }, true);
      window.addEventListener('pagehide', function () {
        if (state.sid && Date.now() - staying > 5000) beacon('chat_end', { sid: state.sid });
      });
      try {
        var last = +localStorage.getItem(STORE + '-tick') || 0;
        if (Date.now() - last > TICK_MS) { localStorage.setItem(STORE + '-tick', String(Date.now())); setTimeout(function () { beacon('chat_tick'); }, 4000); }
      } catch (e) {}
    }

    // ── placement: clear of the accessibility button and the reCAPTCHA badge ──
    // Both may share the chat's corner and both load late, so the launcher is
    // stacked above whichever is there, re-measured for a while after load,
    // on resize, and whenever the panel opens; the panel opens just above it.
    function place() {
      if (preview) return;
      var vh = window.innerHeight, vw = window.innerWidth, bottom = 20;
      function same(r) { return r && r.width && r.height && (((r.left + r.width / 2) > vw / 2) === right) && r.top > vh / 2; }
      var badgeEl = document.querySelector('.grecaptcha-badge');
      var br = badgeEl && badgeEl.getBoundingClientRect();
      if (same(br)) bottom = Math.max(bottom, Math.round(vh - br.top) + 10);
      var ada = document.querySelector('#adaptify-root .adaptify-launch, .adaptify-launch');
      var ar = ada && ada.getBoundingClientRect();
      if (same(ar)) bottom = Math.max(bottom, Math.round(vh - ar.top) + 12);
      // a full-width bar fixed to the bottom of the screen (a site's
      // call-now bar on phones) — sit above it, not on it.
      try {
        var seen = [];
        (document.elementsFromPoint ? document.elementsFromPoint(right ? vw - 40 : 40, vh - 2) : []).forEach(function (el) {
          for (var e = el; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
            if (e === host || seen.indexOf(e) !== -1) break;
            seen.push(e);
            var cs = getComputedStyle(e);
            if (cs.position === 'fixed' || cs.position === 'sticky') {
              var fr = e.getBoundingClientRect();
              if (fr.width >= vw * 0.6 && fr.bottom >= vh - 2 && fr.height < vh * 0.4) bottom = Math.max(bottom, Math.round(vh - fr.top) + 12);
              break;
            }
          }
        });
      } catch (e) {}
      // full screen on a phone, keep the send button out from under an
      // accessibility button in a bottom corner.
      compose.style.paddingLeft = ''; compose.style.paddingRight = '';
      if (isOpen && window.matchMedia && window.matchMedia('(max-width:480px)').matches && ar && ar.width && ar.top > vh - 140) {
        if (ar.left + ar.width / 2 > vw / 2) compose.style.paddingRight = Math.round(vw - ar.left + 8) + 'px';
        else compose.style.paddingLeft = Math.round(ar.right + 8) + 'px';
      }
      launch.style.bottom = bottom + 'px';
      var lh = launch.getBoundingClientRect().height || 56;
      var pb = bottom + lh + 12;
      panel.style.bottom = pb + 'px';
      panel.style.maxHeight = Math.max(260, vh - pb - 12) + 'px';
    }

    // ── go ──
    welcome();
    showMode();
    if (preview) {
      // a sample exchange, with a link in the bot's reply so its color shows too
      bubble('visitor', 'Do you have any openings this Saturday?');
      var reply = bubble('agent', 'We do! Saturdays we\'re open 9 to 1. ');
      var book = document.createElement('a'); book.textContent = 'Book a time';
      reply.appendChild(book); reply.appendChild(document.createTextNode(' and I\'ll save you a spot.'));
      start.hidden = true; compose.hidden = false; input.placeholder = 'Type your message…';
      isOpen = true; panel.hidden = false; launch.setAttribute('aria-expanded', 'true');
      panel.style.bottom = '88px'; panel.style.height = 'calc(100% - 108px)';
      return { host: host };
    }
    place();
    var n = 0, iv = setInterval(function () { place(); if (++n >= 30) clearInterval(iv); }, 700);
    window.addEventListener('resize', place);
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible' && state.sid && (isOpen || waiting)) poll(); });
    if (state.sid) {
      if (state.open && !(window.matchMedia && window.matchMedia('(max-width:480px)').matches)) open(false);
      else poll();
    }
    return { host: host, open: open, close: close };
  }

  // The CMS preview: draw the widget into a box with these settings, offline.
  // palette() is the colors a chat with these settings gets (settings.look: the
  // site's brand colors; theme: 'light' or 'dark'), and contrast() the contrast
  // ratio of two colors — the CMS's color editor checks itself against both.
  window.FourgeChat = {
    version: 2,
    preview: function (container, settings) {
      if (!container) return null;
      var old = container.querySelector('[data-fourge-chat-preview]'); if (old) old.remove();
      var box = document.createElement('div'); box.setAttribute('data-fourge-chat-preview', '');
      box.style.cssText = 'position:absolute;inset:0;';
      container.appendChild(box);
      return build(merge(DEFAULTS, settings || {}), box, { preview: true, look: (settings && settings.look) || null });
    },
    palette: function (settings, theme) {
      var cfg = merge(DEFAULTS, settings || {}), p = palette(cfg, (settings && settings.look) || {}, theme || cfg.theme), out = {};
      PARTS.forEach(function (k) { out[k] = p[k]; });
      return out;
    },
    contrast: contrast,
    // the header textures, and one as CSS background layers for a header of this color ('' for none)
    textures: TEXTURES.slice(),
    texture: function (id, color) { return texture(TEXTURES.indexOf(id) === -1 ? 'dots' : id, light(hex(color) || '#000000')); },
    // a picture as the header's texture: the CSS for a layer over the header's color ('' when the address won't do)
    picture: function (src, tint, level) { var u = textureUrl({ textureImage: src }); return u ? picture(u, tint !== false, level) : ''; }
  };
  if (PREVIEW_ONLY) return;

  ready(function () {
    fetch(CFG_URL, { cache: 'no-cache' })
      .then(function (r) { return r.ok ? r.json() : {}; })
      .catch(function () { return {}; })
      .then(function (j) {
        var cfg = merge(DEFAULTS, j || {});
        if (!cfg.enabled || document.getElementById('fourge-chat')) return;
        build(cfg, document.body);
      });
  });
})();
