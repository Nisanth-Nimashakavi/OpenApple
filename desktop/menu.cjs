'use strict';
function trayMenu({ total, varieties, choice, feed, choose, quit }) {
  // One unbroken radio group: Electron checks the first item of a group that has none checked.
  const option = (label, name) => ({
    label,
    type: 'radio',
    checked: choice === name,
    click: () => choose(name),
  });
  return [
    { label: '🍎 Feed Apple Now', click: feed },
    {
      label: `Apple: ${choice || 'Auto'}`,
      submenu: [
        option('Auto (match the work)', ''),
        ...varieties.map(({ name, emoji, tag }) =>
          option(`${emoji} ${name}${tag ? ` – ${tag}` : ''}`, name),
        ),
      ],
    },
    { label: `Total Fed: ${total} 🍏`, enabled: false },
    { type: 'separator' },
    { label: 'Quit OpenApple', click: quit },
  ];
}
module.exports = { trayMenu };
