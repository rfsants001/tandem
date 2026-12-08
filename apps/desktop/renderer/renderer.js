// Placeholder até o renderer Angular (ver specs/app-desktop.md).
window.tandem?.info().then((i) => {
  document.getElementById('info').textContent = `v${i.version} · ${i.platform}`;
});
