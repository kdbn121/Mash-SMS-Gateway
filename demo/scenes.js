// The drawn parts of the MASH-SMS-GATEAWAY film. Credit: MASHWOOD CREATIONS
const INK = '#14182b', SUN = '#ffcf33', RED = '#ff4b2b', SEA = '#12a37f', PAPER = '#fff8e1';
const box = (x, y, w, h, r, f, more = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${f}" ${more}/>`;
const say = (x, y, s, size, f = INK, more = '') => `<text x="${x}" y="${y}" font-size="${size}" fill="${f}" ${more}>${s}</text>`;
// A SIM card, 300 by 420, with its gold contacts. on: how many contacts are lit, 0 to 1.
function sim(on = 1, body = PAPER) { const g = [[60, 190, 84, 56], [60, 254, 84, 56], [60, 318, 84, 44], [156, 190, 84, 56], [156, 254, 84, 56], [156, 318, 84, 44]]; return `<path d="M22 0H206L300 94V398a22 22 0 0 1-22 22H22A22 22 0 0 1 0 398V22A22 22 0 0 1 22 0Z" fill="${body}" stroke="${INK}" stroke-width="7"/>${g.map(([x, y, w, h], i) => box(x, y, w, h, 9, on * 6 > i ? '#e9a800' : '#d8d0b8', `stroke="${INK}" stroke-width="5"`)).join('')}`; }
function handset(inner, { w = 250, h = 500, dark = false } = {}) { return `${box(0, 0, w, h, 38, INK)}${box(12, 12, w - 24, h - 24, 28, dark ? '#2a2f47' : '#fff')}${box(w / 2 - 34, 24, 68, 14, 7, INK)}${inner}`; }
const bubble = (x, y, w, h, f, tail = 'l') => `${box(x, y, w, h, 26, f)}<path d="${tail === 'l' ? `M${x + 10} ${y + h - 30}L${x - 16} ${y + h}L${x + 46} ${y + h}Z` : `M${x + w - 10} ${y + h - 30}L${x + w + 16} ${y + h}L${x + w - 46} ${y + h}Z`}" fill="${f}"/>`;
const at = (x, y, s, r, inner, o = 1) => `<g transform="translate(${x} ${y}) rotate(${r}) scale(${s})" opacity="${o}">${inner}</g>`;
const svg = (id) => `<svg id="${id}" width="1920" height="1080" viewBox="0 0 1920 1080" style="position:absolute;inset:0;font-family:Archivo;font-weight:700"></svg>`;
const HELLO = ['Your table is ready.', 'Parcel outside.', 'Code 482913', 'See you at 6?', 'Gate 4 is open.', 'Rent received.'];
// A SIM lands, wakes up, and starts sending. Runs as a loop from t = 1.6 to 5.6.
function hero(t) {
  scene('hero', `${svg('hs')}<h1 id="ha" style="position:absolute;left:110px;top:150px;font-size:158px"></h1><div id="hb" style="position:absolute;left:118px;top:872px;font-size:46px;font-weight:600"></div>`);
  const k = back(seg(t, 0, 0.7)), lit = seg(t, 0.6, 0.8), beat = t > 1.4 ? Math.abs(Math.sin((t - 1.6) * Math.PI)) ** 6 * 10 : 0; let s = '';
  for (let i = 0; i < 3; i++) { const r = ((t - 1.2 + i / 1.5) % 2) / 2; if (t > 1.4) s += `<circle cx="1250" cy="560" r="${190 + r * 720}" fill="none" stroke="${INK}" stroke-width="${10 * (1 - r)}" opacity="${0.5 * (1 - r)}"/>`; }
  for (let i = 0; i < 6; i++) { const life = 2, u = ((t - 1.4 - i * life / 6) % life + life) % life / life; if (t < 1.4 + i * life / 6) continue; const a = (-68 + i * 27) * Math.PI / 180, d = 180 + io(clamp(u * 1.25)) * 470, x = 1250 + Math.cos(a) * d * 0.72, y = 560 + Math.sin(a) * d * 0.72, w = 90 + HELLO[i].length * 21, z = out(clamp(u * 5)) * (1 - io(seg(u, 0.82, 0.18))); s += at(x, y, z, Math.sin(i * 9) * 5, bubble(-w * 0.2, -42, w, 84, i % 3 === 2 ? SEA : i % 2 ? RED : INK) + say(-w * 0.2 + 34, 13, HELLO[i], 36, '#fff')); }
  s += at(1250 - beat, 560 - 900 * (1 - k), 1.05, 8 - 24 * (1 - k), `<g transform="translate(-150 -210) translate(0 ${-beat})">${sim(lit)}</g>`); $('#hs').innerHTML = s;
  words($('#ha'), ['Your SIM', 'cards.', 'Your SMS', 'gateway.'], t, 0.25); words($('#hb'), ['No gateway fee per message.'], t, 0.9);
}
// The code arrives on a phone.
function phone(t, len) {
  scene('phone', `${svg('ps')}<h1 id="pa" style="position:absolute;left:110px;top:330px;font-size:150px"></h1><div id="pb" style="position:absolute;left:118px;top:690px;font-size:46px;font-weight:600;line-height:1.35"></div>`);
  const up = out(seg(t, 0, 0.7)), pop = back(seg(t, 0.7, 0.45)), buzz = t > 0.7 && t < 1.15 ? Math.sin(t * 90) * 7 : 0, c = T.otp;
  $('#ps').innerHTML = at(1230 + buzz, 90 + (1 - up) * 1100, 1.8, 0, handset(`${say(125, 120, new Date().getFullYear() ? '09:41' : '', 52, INK, 'text-anchor="middle"')}<g transform="translate(125 230) scale(${pop})"><g transform="translate(-125 -62)">${bubble(36, 0, 186, 142, INK)}${say(54, 36, 'MASH', 16, SUN)}${say(54, 60, 'your verification code is', 14, '#fff', 'font-weight="500"')}${say(54, 104, c, 40, '#fff', 'letter-spacing="1"')}${say(54, 128, 'It expires in 10 minutes.', 13, '#c9cfe6', 'font-weight="500"')}</g></g>`));
  words($('#pa'), ['The code', 'lands.'], t, 0.5, len - 0.4); words($('#pb'), ['Sent from your own SIM.', 'Stored only as a keyed hash.'], t, 0.95, len - 0.4);
}
// How a text finds its way. One 8 second loop: SIM 1, then SIM 2, then WhatsApp.
function route(t0) {
  scene('route', `${svg('rs')}<h1 id="ra" style="position:absolute;left:110px;top:64px;font-size:88px"></h1>`); const t = t0 % 8, dark = [t > 2.6 && t < 7.7, t > 5.1 && t < 7.7]; words($('#ra'), ['SIM off? It finds another way.'], t0, 0);
  const y = [330, 590, 850], line = (i) => `M590 590C760 590 700 ${y[i]} 880 ${y[i]}`, line2 = (i) => `M1130 ${y[i]}C1330 ${y[i]} 1290 590 1460 590`; let s = '';
  for (let i = 0; i < 3; i++) for (const l of [line(i), line2(i)]) s += `<path d="${l}" fill="none" stroke="${INK}" stroke-width="6" stroke-dasharray="4 18" stroke-linecap="round" opacity="${i < 2 && dark[i] ? 0.18 : 0.55}"/>`;
  s += `<path d="M330 590H430" stroke="${INK}" stroke-width="6" stroke-dasharray="4 18" stroke-linecap="round" opacity=".55"/>`;
  s += `${box(100, 500, 230, 180, 26, '#fff', `stroke="${INK}" stroke-width="7"`)}${say(215, 582, 'Your app', 38, INK, 'text-anchor="middle"')}${say(215, 628, 'one API call', 26, INK, 'text-anchor="middle" font-weight="500"')}`;
  s += `${box(430, 470, 170, 240, 26, INK)}${say(515, 580, 'MASH', 38, SUN, 'text-anchor="middle"')}${say(515, 622, 'gateway', 28, '#fff', 'text-anchor="middle" font-weight="500"')}`;
  const node = (i, name, note, f, off) => at(880, y[i] - 92, 1, 0, `${box(0, 0, 250, 184, 26, off ? '#c9a94a' : f, `stroke="${INK}" stroke-width="7"`)}<g transform="translate(24 40) scale(.24)">${i < 2 ? sim(off ? 0 : 1, off ? '#d8c17c' : PAPER) : `<circle cx="150" cy="200" r="190" fill="#fff"/><path d="M72 290 96 212A92 92 0 1 1 132 252Z" fill="${SEA}"/>`}</g>${say(112, 86, name, i === 2 ? 25 : 34, i === 2 ? '#fff' : INK)}${say(112, 124, off ? 'switched off' : note, 24, i === 2 ? '#fff' : INK, 'font-weight="500"')}`);
  s += node(0, 'SIM 1', 'online', '#fff', dark[0]) + node(1, 'SIM 2', 'online', '#fff', dark[1]) + node(2, 'WhatsApp', 'backup', SEA, false);
  s += at(1460, 370, 0.88, 0, handset(`${say(125, 100, 'Customer', 28, INK, 'text-anchor="middle"')}${[0, 1, 2].map((i) => { const k = back(seg(t, [2.3, 4.8, 7.2][i], 0.35)) * (t > 7.8 ? 1 - seg(t, 7.8, 0.2) : 1); return `<g transform="translate(30 ${140 + i * 104}) scale(${k})">${bubble(0, 0, 190, 78, i === 2 ? SEA : INK)}${say(22, 34, 'Your table', 24, '#fff')}${say(22, 62, 'is ready.', 24, '#fff')}</g>`; }).join('')}`));
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  [0, 2.5, 5].forEach((a, i) => { const u = seg(t, a + 0.2, 2.1); if (u <= 0 || u >= 1) return; const q = u * 3; let x, yy; if (q < 0.6) { x = mix(330, 440, q / 0.6); yy = 590; } else { const second = q > 1.8, v = io(second ? (q - 1.8) / 1.2 : (q - 0.6) / 1.2); p.setAttribute('d', second ? line2(i) : line(i)); const o = p.getPointAtLength(p.getTotalLength() * v); x = o.x; yy = o.y; } s += at(x, yy, 1, 0, `<circle r="52" fill="${RED}"/><path d="M-26 -16H26V14H-4L-16 26V14H-26Z" fill="#fff"/>`); });
  $('#rs').innerHTML = s;
}
function end(t) { scene('end', `${svg('es')}<h1 id="ea" style="position:absolute;left:110px;top:200px;font-size:128px"></h1><div id="eb" style="position:absolute;left:118px;top:660px;font-size:46px;font-weight:600;line-height:1.5"></div>`); $('#es').innerHTML = [0, 1, 2].map((i) => at(1250 + i * 160, 330 + i * 60 + (1 - back(seg(t, 0.1 + i * 0.12, 0.7))) * 1000, 1, -8 + i * 11, sim(seg(t, 0.8 + i * 0.15, 0.6), [PAPER, '#ff8a70', '#79d8bd'][i]))).join(''); words($('#ea'), ['Runs on', 'your machine.', 'Uses your SIMs.'], t, 0.2); words($('#eb'), ['MASH-SMS-GATEAWAY', 'github.com/kdbn121/Mash-SMS-Gateway', 'MASHWOOD CREATIONS'], t, 0.8); }
window.film = (T) => { const c = T.chapters, from = (a) => (t) => screen(a + t); return {
  css: `@font-face{font-family:Archivo;src:url(archivo.woff2);font-weight:100 900;font-stretch:62% 125%}:root{--bg:${SUN};--fg:${INK};--hot:${RED};--font:Archivo;--display:Archivo;--weight:850;--track:-.035em;--winshadow:0 30px 60px #7a5a0055}h1{font-stretch:112%}`,
  cuts: [[5.6, hero], [c.phone, from(0)], [3.8, phone], [c.overview - c.phone, from(c.phone)], [8, route], [c.done - c.overview, from(c.overview)], [4.8, end]] }; };
