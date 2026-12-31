// SpecSnap inspector launcher — loaded as ES module via common.html's import map.
//
// Mounts a floating action button (bottom-right, fixed) instead of injecting into
// the existing header (which has no spare horizontal room — adding to it overlapped
// neighboring items per 2026-06-30 review).
//
// Plan: docs/superpowers/plans/2026-06-30-specsnap-inspector-integration.md
// Source: @tw199501/specsnap-inspector-core (vendored under static/lib/specsnap/)

import { createInspector } from '@tw199501/specsnap-inspector-core';

const inspector = createInspector({
	scope: document.body
	// No onSave => default storage ladder: File System Access -> ZIP (fflate) -> individual downloads
});

const label = (window.commonStr && window.commonStr.specSnap) || 'Measure';

const btn = document.createElement('button');
btn.type = 'button';
btn.id = 'specsnap-fab';
btn.setAttribute('aria-label', label);
btn.title = label;

// Inline icon, so the button needs no icon font. The path is a font glyph: 1024 units per em,
// ascent 896, y axis pointing up, hence the negative viewBox origin and the vertical flip.
const SVG_NS = 'http://www.w3.org/2000/svg';
const icon = document.createElementNS(SVG_NS, 'svg');
icon.setAttribute('viewBox', '0 -896 1024 1024');
icon.setAttribute('width', '16');
icon.setAttribute('height', '16');
icon.setAttribute('fill', 'currentColor');
icon.setAttribute('aria-hidden', 'true');
const iconPath = document.createElementNS(SVG_NS, 'path');
iconPath.setAttribute('transform', 'scale(1 -1)');
iconPath.setAttribute('d', 'M641.750109 511.899972l205.227128 204.519-0.704035-115.89966c-0.282433-9.611915 7.489578-18.09103 17.101493-17.808598l12.297071 0c9.611915 0.283456 17.667382 5.936199 17.808598 15.689331l0.565888 172.57752c0 0.14224 0.282433 9.187243 0.282433 9.187243 0.14224 4.804423-0.99056 9.187243-4.100388 12.297071-3.109828 3.109828-7.347339 5.086855-12.297071 4.946662l-8.763594-0.14224c-0.141216 0-0.278339 0-0.420579-0.14224L697.581696 797.833213c-9.611915-0.283456-17.667382-8.200776-17.808598-17.950837l0-12.297071c1.416256-11.44875 10.458189-18.092054 20.070104-17.808598l112.789832-0.283456-204.66124-203.814965c-9.329483-9.329483-9.329483-24.449855 0-33.778314 9.329483-9.470699 24.452925-9.470699 33.782408 0L641.750109 511.899972zM383.095141 319.11010699999997L177.726797 115.29411900000002l0.707105 115.338888c0.283456 9.607822-7.492648 18.086937-17.104563 17.808598l-13.001105 0c-9.611915-0.283456-17.667382-5.937223-17.808598-15.690354l-0.565888-172.718737c0-0.14224-0.282433-9.187243-0.282433-9.187243-0.14224-4.808516 0.99056-9.187243 4.096295-12.297071 3.109828-3.109828 7.351432-5.086855 12.297071-4.946662l8.762571 0.14224c0.14224 0 0.283456 0 0.425695 0.14224l171.873486-0.708128c9.607822 0.283456 17.667382 8.196683 17.808598 17.950837L344.93503 63.42477399999996c-1.415232 11.44875-10.461259 18.092054-20.074198 17.808598L212.069977 81.51682800000003 416.59 285.32872299999997c9.329483 9.329483 9.329483 24.453948 0 33.782408C407.40685 328.58182999999997 392.424624 328.58182999999997 383.095141 319.11010699999997L383.095141 319.11010699999997zM894.047276 60.03251399999999l-0.424672 172.718737c-0.283456 9.612938-8.200776 15.406898-17.809621 15.690354l-12.296047 0c-9.612938 0.278339-17.243733-8.200776-17.105586-17.808598l0.708128-115.903753L641.750109 319.11010699999997c-9.329483 9.329483-24.452925 9.329483-33.782408 0-9.325389-9.328459-9.325389-24.452925 0-33.782408L812.490795 81.51682800000003l-112.789832-0.283456c-9.611915 0.283456-18.515702-6.502088-20.073174-17.808598l0-12.297071c0.282433-9.611915 8.200776-17.667382 17.808598-17.950837l171.166381 0.708128c0.141216 0 0.282433-0.14224 0.424672-0.14224l8.763594-0.14224c4.803399-0.141216 9.187243 1.694595 12.296047 4.946662 3.109828 3.109828 4.238534 7.488555 4.097318 12.297071 0 0-0.14224 9.046027-0.14224 9.187243L894.047276 60.03149099999996zM212.216309 749.493252l112.789832 0.283456c9.607822-0.283456 18.512632 6.502088 20.070104 17.808598L345.076246 779.883399c-0.283456 9.611915-8.196683 17.667382-17.808598 17.950837l-172.011632-0.708128c-0.14224 0-0.283456 0.14224-0.425695 0.14224l-8.761548 0.14224c-4.808516 0.141216-9.187243-1.694595-12.297071-4.946662-3.109828-3.109828-4.242627-7.488555-4.096295-12.297071 0 0 0.282433-9.046027 0.282433-9.187243l0.420579-172.718737c0.14224-9.608845 8.200776-15.406898 17.808598-15.686261l13.005198 0c9.611915-0.282433 17.242709 8.196683 17.10047 17.808598l-0.564865 115.334795 205.231221-203.958228c9.324366-9.329483 24.448832-9.329483 33.777291 0 9.329483 9.329483 9.329483 24.452925 0 33.782408L212.216309 749.493252 212.216309 749.493252zM212.216309 749.493252');
icon.appendChild(iconPath);
btn.appendChild(icon);

Object.assign(btn.style, {
	position: 'fixed',
	top: '14px',
	left: '212px',
	width: '32px',
	height: '32px',
	borderRadius: '50%',
	border: '0',
	background: '#141413',
	color: '#fff',
	fontSize: '16px',
	cursor: 'pointer',
	zIndex: '9000',
	boxShadow: '0 2px 6px rgba(0,0,0,0.3)',
	display: 'flex',
	alignItems: 'center',
	justifyContent: 'center'
});

btn.addEventListener('mouseenter', () => { btn.style.background = '#35342F'; });
btn.addEventListener('mouseleave', () => { btn.style.background = '#141413'; });
btn.addEventListener('click', () => inspector.toggle());

// Robust mount: wait for window.load so the page scripts have finished building body,
// then self-repair via MutationObserver in case any later script removes the button.
function mountFab() {
	if (document.getElementById('specsnap-fab')) return;
	document.body.appendChild(btn);
}
if (document.readyState === 'complete') {
	mountFab();
} else {
	window.addEventListener('load', mountFab);
}
new MutationObserver(mountFab).observe(document.body, { childList: true });

// Keep public global for backward-compat / external triggers.
window.launchSpecSnap = () => inspector.toggle();
