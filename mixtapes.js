// Add, remove and reorder tracks in the mixtape form.
const tracks = document.querySelector('#mixtape-tracks');
const template = document.querySelector('#track-template');
const add = document.querySelector('#add-track');
const count = document.querySelector('#track-count');

function updateTracks() {
  const rows = [...tracks.children];
  rows.forEach((row, i) => {
    row.querySelector('.track-number').textContent = i + 1;
    row.querySelector('.track-up').disabled = i === 0;
    row.querySelector('.track-down').disabled = i === rows.length - 1;
    row.querySelector('.track-remove').disabled = rows.length === 1;
  });
  add.disabled = rows.length >= 20;
  count.textContent = rows.length + ' / 20 tracks';
}

add.addEventListener('click', () => {
  if (tracks.children.length >= 20) return;
  tracks.append(template.content.cloneNode(true));
  updateTracks();
});

tracks.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  const row = button.closest('fieldset');
  if (!row) return;
  if (button.classList.contains('track-remove') && tracks.children.length > 1) row.remove();
  if (button.classList.contains('track-up') && row.previousElementSibling) tracks.insertBefore(row, row.previousElementSibling);
  if (button.classList.contains('track-down') && row.nextElementSibling) tracks.insertBefore(row.nextElementSibling, row);
  updateTracks();
});

updateTracks();
