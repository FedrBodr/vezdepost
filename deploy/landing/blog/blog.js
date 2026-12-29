// Общий скрипт страниц блога.

// first-touch: откуда пришёл посетитель в первый раз. Тот же формат, что у
// лендинга (deploy/landing/index.html) и libraries/helpers/src/utils/first.touch.ts;
// по path (/blog/...) видно, что регистрация пришла из блога.
(function () {
  try {
    if (/(?:^|;\s*)vp_first_touch=/.test(document.cookie)) return;
    var params = new URLSearchParams(location.search);
    var utm = {};
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'].forEach(function (k) {
      var v = params.get(k);
      if (v) utm[k] = v.slice(0, 200);
    });
    var touch = {
      src: 'landing',
      ref: (document.referrer || '').slice(0, 500),
      path: (location.pathname + location.search).slice(0, 500),
      utm: utm,
      at: new Date().toISOString()
    };
    var domain = /(^|\.)vezdepost\.ru$/.test(location.hostname) ? '; domain=.vezdepost.ru' : '';
    document.cookie = 'vp_first_touch=' + encodeURIComponent(JSON.stringify(touch)) +
      '; path=/; max-age=15552000; samesite=lax' + domain +
      (location.protocol === 'https:' ? '; secure' : '');
  } catch (e) {}
})();

// конверсионные события в Метрику и GA4 — те же, что на лендинге
document.addEventListener('click', function (e) {
  var a = e.target.closest ? e.target.closest('a') : null;
  if (!a) return;
  var goal = a.href.indexOf('app.vezdepost.ru') !== -1 ? 'cta_app_click'
    : a.href.indexOf('github.com/FedrBodr') !== -1 ? 'github_click'
    : a.href.indexOf('t.me/FedrBodr') !== -1 ? 'tg_footer_click'
    : null;
  if (!goal) return;
  if (typeof ym === 'function') ym(110559699, 'reachGoal', goal);
  if (typeof gtag === 'function') gtag('event', goal, { link_url: a.href });
});

// Язык страницы блога переносится на главную, чтобы «Цены» из английской статьи
// не открывались по-русски. Ключ — тот же, что у переключателя лендинга.
document.addEventListener('click', function (e) {
  var a = e.target.closest ? e.target.closest('a') : null;
  if (!a || a.origin !== location.origin || a.pathname.indexOf('/blog/') === 0) return;
  try {
    localStorage.setItem('vezdepost-language', document.documentElement.lang);
  } catch (error) {}
});

// Нажатие RU/EN — выбор языка, его запоминаем так же, как кнопки лендинга.
document.addEventListener('click', function (e) {
  var a = e.target.closest ? e.target.closest('.language-switcher a') : null;
  if (!a) return;
  try {
    localStorage.setItem('vezdepost-language-choice', a.hreflang);
  } catch (error) {}
});

// Выбранный язык передаём приложению в ?lang=, язык статьи — нет.
// Тот же обработчик — в deploy/landing/index.html (landing-app-lang).
document.addEventListener('click', function (e) {
  var a = e.target.closest ? e.target.closest('a') : null;
  if (!a || a.origin !== 'https://app.vezdepost.ru') return;
  try {
    var language = localStorage.getItem('vezdepost-language-choice');
    if (language !== 'ru' && language !== 'en') return;
    var url = new URL(a.href);
    url.searchParams.set('lang', language);
    a.href = url.href;
  } catch (error) {}
});
