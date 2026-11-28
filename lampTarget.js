// Point a minimizing window collapses into: the dock's screen edge, centered
// on the icon. `icon` is the icon's on-screen rect (magnification included),
// or null when the app has no dock icon, which targets the edge's middle.
export const lampTarget = (icon, position, monitor) => {
  const center = {
    x: icon ? icon.x + icon.width / 2 : monitor.x + monitor.width / 2,
    y: icon ? icon.y + icon.height / 2 : monitor.y + monitor.height / 2,
  };

  switch (position) {
    case 'left':
      return { x: monitor.x, y: center.y, width: 0, height: 0 };
    case 'right':
      return { x: monitor.x + monitor.width, y: center.y, width: 0, height: 0 };
    case 'top':
      return { x: center.x, y: monitor.y, width: 0, height: 0 };
    case 'bottom':
    default:
      return { x: center.x, y: monitor.y + monitor.height, width: 0, height: 0 };
  }
};
