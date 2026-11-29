(function () {
  'use strict';

  /* 使用原生 popover="hint" 承载提示：自带顶层渲染、light-dismiss（点外部即关）、
   * 与其他 hint 互斥。旧版 WebView2 不支持 popover 时回退到 class 显隐（manual fallback），
   * 不依赖 CDN polyfill —— 墨笺是离线桌面应用。 */
  var TIP_ID = 'mj-tooltip';
  var tip = null;
  var timer = null;
  var current = null;
  var DELAY = 320;
  var HAS_POPOVER = Object.hasOwn(HTMLElement.prototype, 'popover');

  function ensureTip() {
    if (tip) return tip;
    tip = document.getElementById(TIP_ID);
    if (!tip) {
      tip = document.createElement('div');
      tip.id = TIP_ID;
      tip.className = 'mtip';
      tip.setAttribute('role', 'tooltip');
      if (HAS_POPOVER) tip.setAttribute('popover', 'hint');
      document.body.appendChild(tip);
    }
    return tip;
  }

  function tipText(el) {
    var t = el.getAttribute('data-tip');
    if (t == null || t.trim() === '') return null;
    return t;
  }

  function place(el) {
    var r = el.getBoundingClientRect();
    var box = ensureTip();
    box.textContent = tipText(el);
    if (HAS_POPOVER && !box.matches(':popover-open')) box.showPopover();
    else box.classList.add('show');
    var tr = box.getBoundingClientRect();
    var x = r.left + r.width / 2 - tr.width / 2;
    var y = r.top - tr.height - 8;
    if (y < 4) y = r.bottom + 8;
    if (x < 4) x = 4;
    if (x + tr.width > window.innerWidth - 4) x = window.innerWidth - tr.width - 4;
    box.style.left = Math.round(x) + 'px';
    box.style.top = Math.round(y) + 'px';
  }

  function show(el) {
    var t = tipText(el);
    if (!t) return;
    hide();
    current = el;
    timer = setTimeout(function () { place(el); }, DELAY);
  }

  function hide() {
    if (timer) { clearTimeout(timer); timer = null; }
    current = null;
    if (!tip) return;
    if (HAS_POPOVER) {
      if (tip.matches(':popover-open')) tip.hidePopover();
    } else {
      tip.classList.remove('show');
    }
  }

  function targetOf(node) {
    while (node && node !== document) {
      if (node.hasAttribute && node.hasAttribute('data-tip')) return node;
      node = node.parentNode;
    }
    return null;
  }

  /* 显式 ARIA 接线（指南要求）：工具栏按钮自身有动作，提示是补充描述，
   * 用 aria-describedby 而不是 aria-expanded；脚本在 DOM 解析后一次性扫完，
   * 供屏幕阅读器在任何交互之前就能读到关联。 */
  function wireAria() {
    var box = ensureTip();
    document.querySelectorAll('[data-tip]').forEach(function (el) {
      if (!el.hasAttribute('aria-describedby')) el.setAttribute('aria-describedby', TIP_ID);
    });
    box.setAttribute('role', 'tooltip');
  }

  function init() {
    wireAria();
    document.addEventListener('mouseover', function (e) {
      var el = targetOf(e.target);
      if (el) show(el);
      else if (current) hide();
    });
    document.addEventListener('mouseout', function (e) {
      var el = targetOf(e.target);
      if (!el) return;
      var to = e.relatedTarget;
      if (to && el.contains(to)) return;
      hide();
    });
    document.addEventListener('focusin', function (e) {
      var el = targetOf(e.target);
      if (el) show(el);
    });
    document.addEventListener('focusout', function () { hide(); });
    window.addEventListener('scroll', hide, true);
    window.addEventListener('blur', hide);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) hide();
    });
  }

  window.MJTooltip = { show: show, hide: hide, refresh: wireAria };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
