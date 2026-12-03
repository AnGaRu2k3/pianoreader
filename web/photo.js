// Photos of sheet music, e.g. pages of a book taken with a phone: read them upright,
// let the user turn and crop them or split a two-page spread, and hand the recogniser
// a picture of only the music.

const MAX_SIDE = 3200; // the recogniser scales to 1920 px wide anyway; this keeps uploads quick

// Decodes a picture with its camera orientation applied (EXIF).
export async function openImage(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    const kind = /hei[cf]/i.test(file.type || file.name) ? "HEIC photos" : "this kind of file";
    throw new Error(`The browser cannot open ${kind}. Save it as JPEG or PNG and try again.`);
  }
}

const turned = (bitmap, rotate) => (rotate % 180 ? [bitmap.height, bitmap.width] : [bitmap.width, bitmap.height]);

// Draws the turned picture so that the area `crop` (fractions of it) fills w x h.
function paint(g, bitmap, rotate, crop, w, h) {
  const [rw, rh] = turned(bitmap, rotate);
  g.save();
  g.scale(w / (crop.w * rw), h / (crop.h * rh));
  g.translate(-crop.x * rw, -crop.y * rh);
  g.translate(rw / 2, rh / 2);
  g.rotate((rotate * Math.PI) / 180);
  g.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
  g.restore();
}

export const FULL = { x: 0, y: 0, w: 1, h: 1 };

// The page as the recogniser should see it: turned, cropped, at most MAX_SIDE.
export function render(page, maxSide = MAX_SIDE) {
  const [rw, rh] = turned(page.bitmap, page.rotate);
  const cw = page.crop.w * rw, ch = page.crop.h * rh;
  const scale = Math.min(1, maxSide / Math.max(cw, ch));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(cw * scale)), Math.max(1, Math.round(ch * scale)));
  const g = canvas.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.imageSmoothingQuality = "high";
  paint(g, page.bitmap, page.rotate, page.crop, canvas.width, canvas.height);
  return canvas;
}

export async function imageBytes(page) {
  const blob = await render(page).convertToBlob({ type: "image/jpeg", quality: 0.92 });
  return blob.arrayBuffer();
}

export async function thumbnail(page) {
  return URL.createObjectURL(await render(page, 360).convertToBlob({ type: "image/jpeg", quality: 0.8 }));
}

// A wide photo is often an open book (two pages) or a page taken sideways.
export function looksWide(page) {
  const [rw, rh] = turned(page.bitmap, page.rotate);
  return page.crop.w * rw > 1.15 * page.crop.h * rh;
}

// Crop fractions follow the picture when it is turned a quarter.
const turnCrop = (c, clockwise) => (clockwise ? { x: 1 - c.y - c.h, y: c.x, w: c.h, h: c.w } : { x: c.y, y: 1 - c.x - c.w, w: c.h, h: c.w });

// Opens the editor dialog. Resolves to null (cancelled), { rotate, crop } or
// { rotate, split: [leftCrop, rightCrop] }.
export function edit(page) {
  const dialog = document.getElementById("editor"), canvas = document.getElementById("crop");
  const g = canvas.getContext("2d");
  let rotate = page.rotate, crop = { ...page.crop }, drag = null;
  const button = (id) => dialog.querySelector(`#${id}`);

  const layout = () => {
    const [rw, rh] = turned(page.bitmap, rotate);
    const maxW = Math.min(innerWidth - 64, 1100), maxH = innerHeight - 220;
    const scale = Math.min(maxW / rw, maxH / rh);
    canvas.width = Math.round(rw * scale * devicePixelRatio);
    canvas.height = Math.round(rh * scale * devicePixelRatio);
    canvas.style.width = `${Math.round(rw * scale)}px`;
    canvas.style.height = `${Math.round(rh * scale)}px`;
    draw();
  };

  const draw = () => {
    const { width: w, height: h } = canvas;
    paint(g, page.bitmap, rotate, FULL, w, h);
    const c = drag?.rect ?? crop;
    g.fillStyle = "rgba(0, 0, 0, 0.55)";
    g.beginPath();
    g.rect(0, 0, w, h);
    g.rect(c.x * w, c.y * h, c.w * w, c.h * h);
    g.fill("evenodd");
    g.strokeStyle = "#a892ff";
    g.lineWidth = 2 * devicePixelRatio;
    g.strokeRect(c.x * w, c.y * h, c.w * w, c.h * h);
    g.setLineDash([6 * devicePixelRatio, 6 * devicePixelRatio]);
    g.beginPath();
    g.moveTo((c.x + c.w / 2) * w, c.y * h);
    g.lineTo((c.x + c.w / 2) * w, (c.y + c.h) * h);
    g.stroke(); // where "Split in two" would cut
    g.setLineDash([]);
  };

  const at = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId);
    drag = { from: at(e), rect: null };
  };
  canvas.onpointermove = (e) => {
    if (!drag) return;
    const a = drag.from, b = at(e);
    drag.rect = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
    draw();
  };
  canvas.onpointerup = () => {
    if (drag?.rect && drag.rect.w > 0.03 && drag.rect.h > 0.03) crop = drag.rect;
    drag = null;
    draw();
  };

  button("rotate-left").onclick = () => { rotate = (rotate + 270) % 360; crop = turnCrop(crop, false); layout(); };
  button("rotate-right").onclick = () => { rotate = (rotate + 90) % 360; crop = turnCrop(crop, true); layout(); };
  button("reset-crop").onclick = () => { crop = { ...FULL }; draw(); };

  return new Promise((resolve) => {
    const done = (result) => {
      removeEventListener("resize", layout);
      dialog.onclose = null;
      dialog.close();
      resolve(result);
    };
    button("split").onclick = () => {
      const half = crop.w / 2;
      done({ rotate, split: [{ ...crop, w: half }, { ...crop, x: crop.x + half, w: half }] });
    };
    button("apply").onclick = () => done({ rotate, crop });
    button("cancel").onclick = () => done(null);
    dialog.onclose = () => done(null); // Esc
    addEventListener("resize", layout);
    dialog.showModal();
    layout();
  });
}
