// 手机 / 电脑自动切换：手机打开后台进手机版，电脑打开手机版进电脑版后台。
// 用户点过“手机版 / 电脑版”切换链接（网址带 ?ui=m 或 ?ui=pc）后按他的选择，不再自动跳。
// 后台网址带 #页面 时（手机版“更多”里点进来的）不跳，直接显示该页的手机排版。
(function () {
  var KEY = 'shouyin_ui', page = (document.currentScript && document.currentScript.getAttribute('data-page')) || '';
  function get() { try { return localStorage.getItem(KEY) || ''; } catch (e) { return ''; } }
  function set(v) { try { v ? localStorage.setItem(KEY, v) : localStorage.removeItem(KEY); } catch (e) {} }
  var q = new URLSearchParams(location.search), ui = q.get('ui');
  if (ui === 'm' || ui === 'pc') {
    set(ui); q.delete('ui');
    history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash);
  }
  var ua = navigator.userAgent, short = Math.min(screen.width || 9999, screen.height || 9999);
  // 手机：UA 带 Mobi / iPhone，或安卓、鸿蒙且屏幕短边小于 600（平板按电脑处理），或浏览器窗口窄于 760
  var phone = /Mobi|iPhone|iPod/i.test(ua) || (/Android|HarmonyOS|OpenHarmony/i.test(ua) && short < 600)
    || (short < 600 && window.matchMedia && matchMedia('(pointer: coarse)').matches) || (window.innerWidth || 9999) <= 760;
  var want = get() || (phone ? 'm' : 'pc');
  window.ShouyinUI = { phone: phone, want: want, set: set };
  if (page === 'pc' && want === 'm' && !location.hash) location.replace('/web/m/');
  else if (page === 'm' && want === 'pc') location.replace('/web/admin/');
})();
