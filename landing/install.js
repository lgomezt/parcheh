const launch = document.getElementById('launch');
const request = document.getElementById('prompt');
const statusLine = document.querySelector('[role=status]');
const copy = document.querySelector('button');
copy.hidden = false;

async function copyRequest() {
  try {
    await navigator.clipboard.writeText(request.textContent);
    statusLine.textContent = 'Copied. Paste it in your app.';
    return true;
  } catch {
    const range = document.createRange();
    range.selectNodeContents(request);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    statusLine.textContent = 'Choose Copy from your device’s menu.';
    return false;
  }
}
copy.addEventListener('click', copyRequest);

if (launch?.hasAttribute('data-copy')) {
  launch.addEventListener('click', async event => {
    event.preventDefault();
    if (await copyRequest()) location.assign(launch.href);
  });
} else if (launch && window.top === window.self &&
           performance.getEntriesByType('navigation')[0]?.type === 'navigate') {
  // A browser may require another click. Leave the native link and Copy available.
  function tryLaunch() {
    if (document.visibilityState !== 'visible') return;
    document.removeEventListener('visibilitychange', tryLaunch);
    launch.click();
  }
  document.addEventListener('visibilitychange', tryLaunch);
  tryLaunch();
}
