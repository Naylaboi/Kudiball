// KudiBall Splash - shows logo loading animation on every page load / refresh
(function(){
  // No show twice for same navigation (only on full load/refresh)
  if(window.__kbSplashShown) return;
  window.__kbSplashShown = true;

  // Create splash overlay
  var splash = document.createElement('div');
  splash.id = 'kb-splash';
  splash.innerHTML = `
    <div class="kb-splash-inner">
      <div class="kb-splash-ball">⚽</div>
      <div class="kb-splash-logo"><span style="color:#22c55e">Kudi</span><span style="color:#f5b301">Ball</span></div>
      <div class="kb-splash-tag">Ball Don Enter, Kudi Don Enter!</div>
      <div class="kb-splash-bar"><div class="kb-splash-fill"></div></div>
      <div class="kb-splash-load">Loading matches...</div>
    </div>
  `;

  // Styles - inject am, no need splash.css
  var style = document.createElement('style');
  style.textContent = `
    #kb-splash{
      position:fixed;inset:0;z-index:9999;
      background:radial-gradient(120% 55% at 50% -8%, rgba(34,197,94,.15), transparent 60%), #070a08;
      display:flex;align-items:center;justify-content:center;
      transition:opacity .4s ease, visibility .4s;
    }
    #kb-splash.hide{opacity:0;visibility:hidden}
    .kb-splash-inner{text-align:center;animation:kbPop .5s ease both}
    @keyframes kbPop{from{transform:scale(.9);opacity:0}to{transform:scale(1);opacity:1}}
    .kb-splash-ball{font-size:64px;animation:kbBounce 1s ease-in-out infinite}
    @keyframes kbBounce{0%,100%{transform:translateY(0) rotate(-10deg)}50%{transform:translateY(-14px) rotate(10deg)}}
    .kb-splash-logo{font-size:42px;font-weight:900;letter-spacing:-.03em;margin-top:8px;font-family:Arial,Helvetica,sans-serif}
    .kb-splash-tag{color:#8fa096;font-size:13px;margin-top:6px}
    .kb-splash-bar{width:200px;height:6px;background:rgba(255,255,255,.1);border-radius:999px;margin:20px auto 10px;overflow:hidden}
    .kb-splash-fill{height:100%;width:0;background:linear-gradient(90deg,#22c55e,#f5b301);border-radius:999px;animation:kbLoad 1.4s ease forwards}
    @keyframes kbLoad{0%{width:0}60%{width:70%}100%{width:100%}}
    .kb-splash-load{color:#f5b301;font-size:12px;font-weight:700}
  `;
  document.head.appendChild(style);

  // Add to page as soon as possible
  if(document.body){ document.body.appendChild(splash); }
  else { document.addEventListener('DOMContentLoaded', function(){ document.body.appendChild(splash); }); }

  // Hide after load + 1.4s (match bar animation)
  function hideSplash(){
    setTimeout(function(){
      splash.classList.add('hide');
      setTimeout(function(){ splash.remove(); }, 450);
    }, 1400);
  }

  if(document.readyState === 'complete'){ hideSplash(); }
  else { window.addEventListener('load', hideSplash); }

  // Safety: if load hang, still hide after 2.5s
  setTimeout(function(){
    if(document.getElementById('kb-splash')){
      splash.classList.add('hide');
      setTimeout(function(){ if(splash.parentNode) splash.remove(); }, 450);
    }
  }, 2500);
})();
