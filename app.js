'use strict';

/*
 * Символьный арт: фото → картинка из символов (ASCII-арт).
 * Вся обработка идёт в браузере пользователя: наружу не уходит ни один байт.
 */
(() => {
  // =========================================================================
  // 1. Константы
  // =========================================================================

  const MONO_FONT = 'ui-monospace, "Cascadia Mono", Consolas, "Courier New", monospace';

  // Наборы символов: от «лёгкого» (мало «чернил») к «плотному».
  const RAMPS = {
    classic: ' .:-=+*#%@',
    dense: " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$",
    minimal: ' .:+#@',
    blocks: ' ░▒▓█',
    dots: ' .·:;+*#@',
    digits: ' .123456789#',
  };

  // Фон и цвет символов для каждого цветового режима и варианта фона.
  const PALETTES = {
    bw: {
      dark: { bg: '#0b0f14', fg: '#e6edf3' },
      light: { bg: '#faf8f3', fg: '#12171d' },
    },
    color: {
      dark: { bg: '#0b0f14', fg: '#e6edf3' },
      light: { bg: '#faf8f3', fg: '#12171d' },
    },
    green: {
      dark: { bg: '#04120a', fg: '#3fe07f' },
      light: { bg: '#f1fbf4', fg: '#0a6a2f' },
    },
    amber: {
      dark: { bg: '#140d02', fg: '#ffb224' },
      light: { bg: '#fdf6e7', fg: '#7a4700' },
    },
    sepia: {
      dark: { bg: '#1b140d', fg: '#e6cfa6' },
      light: { bg: '#f4ead6', fg: '#5a452f' },
    },
  };

  const DEFAULT_SETTINGS = Object.freeze({
    ramp: 'classic',
    customRamp: '',
    width: 140,
    brightness: 0,
    contrast: 0,
    gamma: 1,
    sharpen: 0,
    invert: false,
    colorMode: 'bw',
    darkBg: true,
    lineHeight: 1,
    smooth: true,
  });

  const PRESETS = {
    terminal: {
      ramp: 'classic', width: 120, brightness: 0, contrast: 15, gamma: 1.1,
      sharpen: 0, invert: false, colorMode: 'green', darkBg: true, lineHeight: 1, smooth: true,
    },
    contour: {
      ramp: 'minimal', width: 140, brightness: 4, contrast: 25, gamma: 1,
      sharpen: 1.4, invert: false, colorMode: 'bw', darkBg: false, lineHeight: 1, smooth: true,
    },
    dense: {
      ramp: 'dense', width: 230, brightness: 0, contrast: 10, gamma: 1.05,
      sharpen: 0.35, invert: false, colorMode: 'bw', darkBg: true, lineHeight: 0.95, smooth: true,
    },
    poster: {
      ramp: 'blocks', width: 110, brightness: 0, contrast: 12, gamma: 1.15,
      sharpen: 0, invert: false, colorMode: 'color', darkBg: true, lineHeight: 1, smooth: true,
    },
  };

  const WIDTH_MIN = 40;
  const WIDTH_MAX = 320;
  const MAX_ROWS = 400;
  const RENDER_DEBOUNCE_MS = 80;
  const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|svg|avif|ico)$/i;

  // Лимиты canvas: у Safari/iOS есть потолок по площади и стороне, иначе canvas
  // молча остаётся пустым. Экспорт — щедрее, превью — скромнее.
  const EXPORT_MAX_PIXELS = 1.6e7;
  const EXPORT_MAX_SIDE = 8192;
  const PREVIEW_MAX_PIXELS = 8e6;
  const PREVIEW_MAX_SIDE = 4096;

  // Логический размер ячейки в цветном превью (CSS-пиксели на символ).
  const PREVIEW_CELL_MIN = 4;
  const PREVIEW_CELL_MAX = 24;

  // С какого размера предупреждать, что фото очень большое (пикселей).
  const HUGE_IMAGE_PIXELS = 4e7;

  // Невидимые и управляющие символы, которые нельзя использовать в рампе:
  // пробел (U+0020) и обычная пунктуация под запрет не попадают.
  const INVISIBLE_RAMP_RE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060\uFEFF]/g;

  // =========================================================================
  // 2. Мелкие утилиты
  // =========================================================================

  function clamp(value, min, max) {
    return value < min ? min : value > max ? max : value;
  }

  function formatSigned(value) {
    return value > 0 ? '+' + value : String(value);
  }

  function formatFixed2(value) {
    return Number(value).toFixed(2);
  }

  function parseClamped(fallback, min, max, integer) {
    return (raw) => {
      const n = Number(raw);
      let v = Number.isFinite(n) ? n : fallback;
      if (integer) v = Math.round(v);
      else v = Math.round(v * 100) / 100;
      return clamp(v, min, max);
    };
  }

  // =========================================================================
  // 3. Цвет и свет
  // =========================================================================

  // Таблица sRGB → линейное значение (0..255 → 0..1).
  const LIN_LUT = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    LIN_LUT[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function linearToSrgb(v) {
    if (v <= 0) return 0;
    if (v >= 1) return 1;
    return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  }

  function rgbToHsl(r, g, b) {
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const d = max - min;
    let h = 0;
    let s = 0;
    if (d > 1e-6) {
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
      else if (max === g) h = ((b - r) / d + 2) / 6;
      else h = ((r - g) / d + 4) / 6;
    }
    return [h, s, l];
  }

  function hueToChannel(p, q, t) {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  }

  function hslToRgb(h, s, l) {
    if (s <= 0) {
      const v = Math.round(l * 255);
      return [v, v, v];
    }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    return [
      Math.round(hueToChannel(p, q, h + 1 / 3) * 255),
      Math.round(hueToChannel(p, q, h) * 255),
      Math.round(hueToChannel(p, q, h - 1 / 3) * 255),
    ];
  }

  // Цвет символа в режиме «Оригинальные цвета»: hue сохраняем, насыщенность слегка
  // подтягиваем, а светлость сдвигаем в читаемый диапазон для выбранного фона.
  function writeCellColor(out, offset, linearR, linearG, linearB, darkBg) {
    const hsl = rgbToHsl(linearToSrgb(linearR), linearToSrgb(linearG), linearToSrgb(linearB));
    const s = Math.min(1, hsl[1] * 1.3);
    const l = darkBg ? 0.42 + hsl[2] * 0.5 : 0.1 + hsl[2] * 0.38;
    const rgb = hslToRgb(hsl[0], s, l);
    out[offset] = rgb[0];
    out[offset + 1] = rgb[1];
    out[offset + 2] = rgb[2];
  }

  // =========================================================================
  // 4. Работа с рампой и геометрией
  // =========================================================================

  function resolveRamp(settings) {
    if (settings.ramp === 'custom') {
      // Убираем управляющие и невидимые символы: иначе можно получить пустую картинку.
      const custom = String(settings.customRamp || '').replace(INVISIBLE_RAMP_RE, '');
      if (custom.trim().length > 0) return custom;
      return RAMPS.classic;
    }
    return RAMPS[settings.ramp] || RAMPS.classic;
  }

  // Какой символ рампы соответствует значению яркости 0..1.
  // На тёмном фоне светлое = плотный символ, на светлом — наоборот.
  function rampIndex(value, rampLen, darkBg, invert) {
    let t = darkBg ? value : 1 - value;
    if (invert) t = 1 - t;
    const index = Math.round(t * (rampLen - 1));
    return index < 0 ? 0 : index > rampLen - 1 ? rampLen - 1 : index;
  }

  // Высота в символах: символ примерно вдвое выше, чем шире (cellAspect ≈ 2).
  // Верхний предел строк здесь не режется — его контролирует computeResult,
  // уменьшая при необходимости ширину, чтобы не ломать пропорции.
  function computeRows(cols, imgW, imgH, cellAspect) {
    const ratio = imgW > 0 && imgH > 0 ? imgH / imgW : 0.75;
    return Math.max(1, Math.round((cols * ratio) / cellAspect));
  }

  // =========================================================================
  // 5. Обработка яркости: яркость → контраст → гамма → резкость
  // =========================================================================

  function sharpenGray(grid, cols, rows, amount) {
    const src = grid.slice();
    const blur = new Float32Array(src.length);
    for (let r = 0; r < rows; r++) {
      const r0 = r > 0 ? r - 1 : 0;
      const r1 = r < rows - 1 ? r + 1 : rows - 1;
      for (let c = 0; c < cols; c++) {
        const c0 = c > 0 ? c - 1 : 0;
        const c1 = c < cols - 1 ? c + 1 : cols - 1;
        const sum =
          src[r0 * cols + c0] + 2 * src[r0 * cols + c] + src[r0 * cols + c1] +
          2 * src[r * cols + c0] + 4 * src[r * cols + c] + 2 * src[r * cols + c1] +
          src[r1 * cols + c0] + 2 * src[r1 * cols + c] + src[r1 * cols + c1];
        blur[r * cols + c] = sum / 16;
      }
    }
    // Unsharp mask: усиливаем разницу между ячейкой и размытой копией.
    for (let i = 0; i < grid.length; i++) {
      const v = src[i] + amount * (src[i] - blur[i]);
      grid[i] = v < 0 ? 0 : v > 1 ? 1 : v;
    }
  }

  function adjustGray(gray, cols, rows, s) {
    const n = gray.length;
    const out = new Float32Array(n);
    const brightness = s.brightness / 100;
    const contrastK = s.contrast >= 0 ? 1 + (s.contrast / 100) * 2 : 1 + s.contrast / 100;
    const invGamma = 1 / s.gamma;
    for (let i = 0; i < n; i++) {
      let v = gray[i] + brightness;
      v = (v - 0.5) * contrastK + 0.5;
      if (v < 0) v = 0;
      else if (v > 1) v = 1;
      out[i] = invGamma === 1 ? v : Math.pow(v, invGamma);
    }
    if (s.sharpen > 0.001) sharpenGray(out, cols, rows, s.sharpen);
    return out;
  }

  // =========================================================================
  // 6. Метрики шрифта и выборка пикселей
  // =========================================================================

  // Метрики моноширинного шрифта: ширина символа в долях кегля и «естественная»
  // высота строки (в долях кегля). Нужны, чтобы картинка не плющилась.
  function measureFontMetrics() {
    const fallback = { widthRatio: 0.6, cellAspect: 2.1, lineRatio: 0.6 * 2.1 };
    const canvas = document.createElement('canvas');
    canvas.width = 8;
    canvas.height = 8;
    const ctx = canvas.getContext('2d');
    if (!ctx) return fallback;
    const size = 100;
    ctx.font = size + 'px ' + MONO_FONT;
    const m = ctx.measureText('M');
    const w = m && m.width > 0 ? m.width : size * 0.6;
    let h = 0;
    if (m && typeof m.fontBoundingBoxAscent === 'number' && typeof m.fontBoundingBoxDescent === 'number') {
      h = m.fontBoundingBoxAscent + m.fontBoundingBoxDescent;
    }
    if (!(h > 0)) h = size * 1.16;
    const widthRatio = w / size;
    const cellAspect = clamp(h / w, 1.5, 2.6);
    return { widthRatio, cellAspect, lineRatio: widthRatio * cellAspect };
  }

  let sampleCanvas = null;
  let sampleCtx = null;

  function getSampleContext() {
    if (!sampleCtx) {
      sampleCanvas = document.createElement('canvas');
      sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
      if (!sampleCtx) throw new Error('Canvas 2D недоступен');
    }
    return sampleCtx;
  }

  // Рисуем фото в маленький offscreen-canvas и считаем по ячейкам:
  //  - средний линейный цвет (для цветного режима);
  //  - среднюю перцептивную яркость 0..1 (для перевода в символы).
  // При «умном сглаживании» каждая ячейка — это 3×3 подпикселя, усреднённых
  // в линейном пространстве; без него — один ближайший пиксель.
  function analyzeImage(source, imgW, imgH, cols, rows, smooth, bgColor) {
    const ss = smooth ? 3 : 1;
    const sw = cols * ss;
    const sh = rows * ss;
    const ctx = getSampleContext();
    sampleCanvas.width = sw;
    sampleCanvas.height = sh;
    ctx.imageSmoothingEnabled = smooth;
    if (smooth) ctx.imageSmoothingQuality = 'high';
    // Прозрачные места становятся фоном, а не чёрными символами.
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, sw, sh);
    ctx.drawImage(source, 0, 0, imgW, imgH, 0, 0, sw, sh);

    const data = ctx.getImageData(0, 0, sw, sh).data;
    const total = cols * rows;
    const gray = new Float32Array(total);
    const rgb = new Float32Array(total * 3);
    const inv = 1 / (ss * ss);

    for (let r = 0; r < rows; r++) {
      const rowBase = r * ss * sw;
      for (let c = 0; c < cols; c++) {
        let lr = 0;
        let lg = 0;
        let lb = 0;
        for (let dy = 0; dy < ss; dy++) {
          let p = (rowBase + dy * sw + c * ss) * 4;
          for (let dx = 0; dx < ss; dx++, p += 4) {
            lr += LIN_LUT[data[p]];
            lg += LIN_LUT[data[p + 1]];
            lb += LIN_LUT[data[p + 2]];
          }
        }
        lr *= inv;
        lg *= inv;
        lb *= inv;
        const i = r * cols + c;
        rgb[i * 3] = lr;
        rgb[i * 3 + 1] = lg;
        rgb[i * 3 + 2] = lb;
        gray[i] = Math.pow(0.2126 * lr + 0.7152 * lg + 0.0722 * lb, 1 / 2.2);
      }
    }
    return { gray, rgb };
  }

  // =========================================================================
  // 7. Главный конвейер: фото + настройки → результат
  // =========================================================================

  function computeResult(source, imgW, imgH, settings, metrics) {
    // Снимок настроек: по нему потом идёт экспорт, даже если ползунок уже сдвинули.
    const s = { ...settings };
    const requestedCols = clamp(Math.round(s.width), WIDTH_MIN, WIDTH_MAX);

    // Очень высокий кадр не влезает в MAX_ROWS строк: уменьшаем ширину, чтобы
    // сохранить пропорции. Если не помогает даже WIDTH_MIN — режем высоту.
    let cols = requestedCols;
    let autoWidth = false;
    let heightLimited = false;
    let rows = computeRows(cols, imgW, imgH, metrics.cellAspect);
    if (rows > MAX_ROWS) {
      if (computeRows(WIDTH_MIN, imgW, imgH, metrics.cellAspect) > MAX_ROWS) {
        cols = WIDTH_MIN;
        heightLimited = true;
      } else {
        while (cols > WIDTH_MIN && computeRows(cols, imgW, imgH, metrics.cellAspect) > MAX_ROWS) cols -= 1;
        autoWidth = cols < requestedCols;
      }
      rows = Math.min(computeRows(cols, imgW, imgH, metrics.cellAspect), MAX_ROWS);
    }

    const palette = PALETTES[s.colorMode] || PALETTES.bw;
    const pair = s.darkBg ? palette.dark : palette.light;
    const chars = Array.from(resolveRamp(s));

    const sampled = analyzeImage(source, imgW, imgH, cols, rows, s.smooth, pair.bg);
    const values = adjustGray(sampled.gray, cols, rows, s);

    const total = cols * rows;
    const idx = new Uint32Array(total);
    const colors = s.colorMode === 'color' ? new Uint8ClampedArray(total * 3) : null;
    const lines = new Array(rows);

    for (let r = 0; r < rows; r++) {
      let line = '';
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const ci = rampIndex(values[i], chars.length, s.darkBg, s.invert);
        idx[i] = ci;
        line += chars[ci];
        if (colors) {
          writeCellColor(colors, i * 3, sampled.rgb[i * 3], sampled.rgb[i * 3 + 1], sampled.rgb[i * 3 + 2], s.darkBg);
        }
      }
      lines[r] = line;
    }

    return {
      cols,
      rows,
      requestedCols,
      autoWidth,
      heightLimited,
      settings: s,
      chars,
      idx,
      colors,
      text: lines.join('\n'),
      bg: pair.bg,
      fg: pair.fg,
    };
  }

  // =========================================================================
  // 8. Отрисовка результата на canvas (превью цветного режима и экспорт PNG)
  // =========================================================================

  function drawAsciiToCanvas(canvas, res, s, cellW, pad, metrics) {
    const cellH = cellW * metrics.cellAspect * s.lineHeight;
    const width = Math.max(1, Math.round(res.cols * cellW + pad * 2));
    const height = Math.max(1, Math.round(res.rows * cellH + pad * 2));
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = res.bg;
    ctx.fillRect(0, 0, width, height);

    const fontSize = cellW / metrics.widthRatio;
    ctx.font = fontSize + 'px ' + MONO_FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const colored = res.colors !== null;
    const chars = res.chars;
    const idx = res.idx;
    const colors = res.colors;
    let lastColor = '';
    ctx.fillStyle = res.fg;

    for (let r = 0; r < res.rows; r++) {
      const y = pad + (r + 0.5) * cellH;
      for (let c = 0; c < res.cols; c++) {
        const i = r * res.cols + c;
        const ch = chars[idx[i]];
        if (ch === ' ') continue;
        if (colored) {
          const color = 'rgb(' + colors[i * 3] + ',' + colors[i * 3 + 1] + ',' + colors[i * 3 + 2] + ')';
          if (color !== lastColor) {
            ctx.fillStyle = color;
            lastColor = color;
          }
        }
        ctx.fillText(ch, pad + (c + 0.5) * cellW, y);
      }
    }
  }

  // =========================================================================
  // 9. Состояние и ссылки на элементы
  // =========================================================================

  const state = {
    settings: { ...DEFAULT_SETTINGS },
    source: null, // HTMLImageElement или HTMLCanvasElement
    sourceW: 0,
    sourceH: 0,
    previewUrl: '',
    result: null,
  };

  let els = null;
  let metrics = { widthRatio: 0.6, cellAspect: 2.1, lineRatio: 0.6 * 2.1 };
  let renderTimer = 0;
  let rafPending = false;
  let toastTimer = 0;
  let loadToken = 0; // защита от гонки: актуален только последний запрос загрузки
  let pngBusy = false; // идёт сборка PNG — кнопка заблокирована
  let renderFailed = false; // чтобы не сыпать тост на каждое движение ползунка
  let appliedStageWidth = 0; // ширина сцены, под которую уже разложен результат

  // =========================================================================
  // 10. Примеры картинок (рисуются кодом на canvas, без внешних URL)
  // =========================================================================

  function drawCat(ctx, w, h) {
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#f3efe6');
    bg.addColorStop(1, '#cfc6b8');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#b9ad9c';
    ctx.fillRect(0, h * 0.78, w, h * 0.22);

    // хвост
    ctx.strokeStyle = '#2e2a2b';
    ctx.lineWidth = w * 0.048;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(w * 0.66, h * 0.9);
    ctx.quadraticCurveTo(w * 0.92, h * 0.86, w * 0.83, h * 0.58);
    ctx.stroke();

    // тело и светлая грудка
    ctx.fillStyle = '#2e2a2b';
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.72, w * 0.19, h * 0.25, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#75696a';
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.79, w * 0.095, h * 0.16, 0, 0, Math.PI * 2);
    ctx.fill();

    // уши
    ctx.fillStyle = '#2e2a2b';
    ctx.beginPath();
    ctx.moveTo(w * 0.375, h * 0.3);
    ctx.lineTo(w * 0.355, h * 0.12);
    ctx.lineTo(w * 0.475, h * 0.24);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(w * 0.625, h * 0.3);
    ctx.lineTo(w * 0.645, h * 0.12);
    ctx.lineTo(w * 0.525, h * 0.24);
    ctx.closePath();
    ctx.fill();

    // голова
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.39, w * 0.155, h * 0.16, 0, 0, Math.PI * 2);
    ctx.fill();

    // глаза
    ctx.fillStyle = '#eadb8c';
    ctx.beginPath();
    ctx.ellipse(w * 0.44, h * 0.38, w * 0.03, h * 0.036, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(w * 0.56, h * 0.38, w * 0.03, h * 0.036, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#141214';
    ctx.beginPath();
    ctx.ellipse(w * 0.44, h * 0.38, w * 0.013, h * 0.03, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(w * 0.56, h * 0.38, w * 0.013, h * 0.03, 0, 0, Math.PI * 2);
    ctx.fill();

    // нос
    ctx.fillStyle = '#cf8f8f';
    ctx.beginPath();
    ctx.moveTo(w * 0.485, h * 0.44);
    ctx.lineTo(w * 0.515, h * 0.44);
    ctx.lineTo(w * 0.5, h * 0.466);
    ctx.closePath();
    ctx.fill();

    // мягкий блик на голове
    const hl = ctx.createRadialGradient(w * 0.44, h * 0.32, 2, w * 0.44, h * 0.32, w * 0.13);
    hl.addColorStop(0, 'rgba(255,255,255,0.3)');
    hl.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = hl;
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.39, w * 0.155, h * 0.16, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawSunset(ctx, w, h) {
    const sky = ctx.createLinearGradient(0, 0, 0, h * 0.72);
    sky.addColorStop(0, '#2b1a52');
    sky.addColorStop(0.45, '#b33a5b');
    sky.addColorStop(0.75, '#f08a3c');
    sky.addColorStop(1, '#ffd37a');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h * 0.72);

    // солнце и его ореол
    const sun = ctx.createRadialGradient(w * 0.5, h * 0.56, 4, w * 0.5, h * 0.56, w * 0.3);
    sun.addColorStop(0, '#fffbe6');
    sun.addColorStop(0.35, '#ffe08a');
    sun.addColorStop(1, 'rgba(255,170,80,0)');
    ctx.fillStyle = sun;
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.56, w * 0.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff6d8';
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.56, w * 0.085, 0, Math.PI * 2);
    ctx.fill();

    // дальние горы
    ctx.fillStyle = '#5b2a56';
    ctx.beginPath();
    ctx.moveTo(0, h * 0.72);
    ctx.lineTo(w * 0.12, h * 0.5);
    ctx.lineTo(w * 0.26, h * 0.64);
    ctx.lineTo(w * 0.42, h * 0.42);
    ctx.lineTo(w * 0.6, h * 0.66);
    ctx.lineTo(w * 0.78, h * 0.5);
    ctx.lineTo(w, h * 0.68);
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fill();

    // ближние горы
    ctx.fillStyle = '#22112e';
    ctx.beginPath();
    ctx.moveTo(0, h);
    ctx.lineTo(0, h * 0.8);
    ctx.lineTo(w * 0.18, h * 0.62);
    ctx.lineTo(w * 0.36, h * 0.82);
    ctx.lineTo(w * 0.55, h * 0.68);
    ctx.lineTo(w * 0.74, h * 0.86);
    ctx.lineTo(w * 0.9, h * 0.72);
    ctx.lineTo(w, h * 0.8);
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();

    // озеро и отблеск солнца
    const lake = ctx.createLinearGradient(0, h * 0.88, 0, h);
    lake.addColorStop(0, '#ff9a4d');
    lake.addColorStop(1, '#3a1b45');
    ctx.fillStyle = lake;
    ctx.fillRect(0, h * 0.88, w, h * 0.12);
    const refl = ctx.createRadialGradient(w * 0.5, h * 0.94, 2, w * 0.5, h * 0.94, w * 0.2);
    refl.addColorStop(0, 'rgba(255,236,170,0.9)');
    refl.addColorStop(1, 'rgba(255,180,90,0)');
    ctx.fillStyle = refl;
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.94, w * 0.2, h * 0.05, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawPortrait(ctx, w, h) {
    const bg = ctx.createRadialGradient(w * 0.62, h * 0.35, 10, w * 0.5, h * 0.5, w * 0.75);
    bg.addColorStop(0, '#8c96a8');
    bg.addColorStop(1, '#2a3140');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = '#131722';
    // плечи
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 1.02, w * 0.42, h * 0.5, 0, 0, Math.PI * 2);
    ctx.fill();
    // шея
    ctx.fillRect(w * 0.435, h * 0.58, w * 0.13, h * 0.22);
    // голова
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.42, w * 0.145, h * 0.2, 0, 0, Math.PI * 2);
    ctx.fill();
    // волосы
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.32, w * 0.165, h * 0.15, 0, 0, Math.PI * 2);
    ctx.fill();

    // контровой свет
    ctx.fillStyle = 'rgba(205,222,255,0.4)';
    ctx.beginPath();
    ctx.ellipse(w * 0.585, h * 0.42, w * 0.028, h * 0.165, 0.12, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(160,190,235,0.28)';
    ctx.beginPath();
    ctx.ellipse(w * 0.73, h * 0.82, w * 0.15, h * 0.075, -0.5, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawSpace(ctx, w, h) {
    ctx.fillStyle = '#05060f';
    ctx.fillRect(0, 0, w, h);

    // туманности
    const neb1 = ctx.createRadialGradient(w * 0.28, h * 0.35, 5, w * 0.28, h * 0.35, w * 0.34);
    neb1.addColorStop(0, 'rgba(180,80,255,0.75)');
    neb1.addColorStop(0.5, 'rgba(90,40,160,0.35)');
    neb1.addColorStop(1, 'rgba(20,10,50,0)');
    ctx.fillStyle = neb1;
    ctx.fillRect(0, 0, w, h);
    const neb2 = ctx.createRadialGradient(w * 0.68, h * 0.6, 5, w * 0.68, h * 0.6, w * 0.32);
    neb2.addColorStop(0, 'rgba(40,170,255,0.65)');
    neb2.addColorStop(0.55, 'rgba(20,70,150,0.3)');
    neb2.addColorStop(1, 'rgba(5,10,40,0)');
    ctx.fillStyle = neb2;
    ctx.fillRect(0, 0, w, h);

    // звёзды — детерминированный генератор, чтобы картинка была одинаковой
    let seed = 20260127;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 220; i++) {
      const x = rnd() * w;
      const y = rnd() * h;
      const rad = rnd() * 1.8 + 0.4;
      const a = 0.35 + rnd() * 0.65;
      ctx.fillStyle = 'rgba(255,255,255,' + a.toFixed(2) + ')';
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }

    // планета с кольцом
    const px = w * 0.66;
    const py = h * 0.42;
    const pr = h * 0.26;
    const planet = ctx.createRadialGradient(px - pr * 0.4, py - pr * 0.4, pr * 0.1, px, py, pr);
    planet.addColorStop(0, '#ffd9a0');
    planet.addColorStop(0.45, '#d97b4a');
    planet.addColorStop(1, '#3a1630');
    ctx.fillStyle = planet;
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,214,170,0.7)';
    ctx.lineWidth = pr * 0.12;
    ctx.beginPath();
    ctx.ellipse(px, py, pr * 1.7, pr * 0.42, -0.35, 0, Math.PI * 2);
    ctx.stroke();
  }

  const EXAMPLES = [
    { id: 'cat', label: 'Кот', draw: drawCat, source: null, thumbUrl: '' },
    { id: 'sunset', label: 'Закат в горах', draw: drawSunset, source: null, thumbUrl: '' },
    { id: 'portrait', label: 'Портрет', draw: drawPortrait, source: null, thumbUrl: '' },
    { id: 'space', label: 'Космос', draw: drawSpace, source: null, thumbUrl: '' },
  ];

  function buildExamples() {
    const W = 640;
    const H = 480;
    for (const ex of EXAMPLES) {
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;
      try {
        ex.draw(ctx, W, H);
        ex.thumbUrl = canvas.toDataURL('image/jpeg', 0.86);
        ex.source = canvas;
      } catch (err) {
        ex.source = null;
      }
      const thumb = document.querySelector('.example[data-example="' + ex.id + '"] img');
      if (thumb && ex.thumbUrl) thumb.src = ex.thumbUrl;
    }
  }

  // =========================================================================
  // 11. Отрисовка результата в DOM
  // =========================================================================

  function scheduleRender() {
    if (!state.source) return;
    if (renderTimer) clearTimeout(renderTimer);
    renderTimer = setTimeout(() => {
      renderTimer = 0;
      if (rafPending) return;
      rafPending = true;
      requestAnimationFrame(() => {
        rafPending = false;
        renderNow();
      });
    }, RENDER_DEBOUNCE_MS);
  }

  // Текст счётчика и пояснение, если ширина/высота результата скорректированы.
  function describeSize(res) {
    let text = res.cols + ' × ' + res.rows + ' символов';
    let note = '';
    if (res.autoWidth) {
      text += ' · ширина уменьшена';
      note = 'Кадр очень высокий: чтобы сохранить пропорции, ширина автоматически уменьшена с '
        + res.requestedCols + ' до ' + res.cols + ' символов.';
    } else if (res.heightLimited) {
      text += ' · высота ограничена';
      note = 'Кадр слишком вытянут по вертикали: даже при минимальной ширине ' + WIDTH_MIN
        + ' символов он выше ' + MAX_ROWS + ' строк, поэтому высота ограничена и пропорции слегка сжаты. '
        + 'Попробуйте обрезать фото сверху или снизу.';
    }
    return { text, note };
  }

  function renderNow() {
    if (!state.source) return;
    let res;
    try {
      res = computeResult(state.source, state.sourceW, state.sourceH, state.settings, metrics);
    } catch (err) {
      // Старый результат больше не соответствует картинке — обнуляем, чтобы
      // экспорт и счётчик не показывали устаревшие данные.
      state.result = null;
      els.toolbar.hidden = true;
      els.sizeCounter.textContent = '—';
      els.resultNote.hidden = true;
      els.resultNote.textContent = '';
      if (!renderFailed) {
        renderFailed = true;
        showToast('Не получилось обработать картинку. Попробуйте другое фото или другую ширину.');
      }
      return;
    }
    renderFailed = false;
    state.result = res;

    const s = res.settings;
    const size = describeSize(res);
    els.sizeCounter.textContent = size.text;
    els.resultNote.textContent = size.note;
    els.resultNote.hidden = !size.note;
    els.emptyState.hidden = true;
    els.stageView.hidden = false;
    els.toolbar.hidden = false;
    els.stage.style.background = res.bg;

    if (res.colors) {
      els.asciiText.hidden = true;
      els.asciiCanvas.hidden = false;
      layoutResultContent();
    } else {
      els.asciiCanvas.hidden = true;
      els.asciiText.hidden = false;
      renderTextResult(res, s);
      layoutResultContent();
    }
  }

  function renderTextResult(res, s) {
    const pre = els.asciiPre;
    pre.textContent = res.text;
    pre.style.color = res.fg;
    pre.style.lineHeight = String(metrics.lineRatio * s.lineHeight);
  }

  function stageInnerWidth() {
    const stage = els.stage;
    const cs = window.getComputedStyle(stage);
    const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    return Math.max(60, stage.clientWidth - padX);
  }

  // Раскладка уже готового результата под текущую ширину сцены.
  function layoutResultContent() {
    const res = state.result;
    if (!res) return;
    appliedStageWidth = els.stage.clientWidth;
    if (res.colors) renderColorPreview(res, res.settings);
    else fitPreFont(res);
  }

  // Подгоняем кегль <pre> под ширину блока. Ниже 8 px не опускаемся: тогда
  // сцена скроллится по горизонтали и показывает подсказку об этом.
  function fitPreFont(res) {
    const avail = stageInnerWidth();
    const size = clamp(avail / (res.cols * metrics.widthRatio), 8, 20);
    const pre = els.asciiPre;
    pre.style.fontSize = size.toFixed(2) + 'px';
    const overflow = pre.scrollWidth > avail + 1;
    els.hScrollHint.hidden = !overflow;
  }

  // Цветное превью: логический размер ячейки подбирается под ширину сцены
  // (маленькие картинки получают крупные символы, большие — скролл, как в
  // текстовом режиме), а canvas рисуется в физических пикселях с учётом
  // плотности экрана и лимитов Safari/iOS по площади и стороне.
  function renderColorPreview(res, s) {
    const canvas = els.asciiCanvas;
    const avail = stageInnerWidth();
    const aspect = metrics.cellAspect * s.lineHeight;
    let logical = clamp(Math.floor(avail / res.cols), PREVIEW_CELL_MIN, PREVIEW_CELL_MAX);
    const fits = (cellPx) => {
      const w = Math.ceil(res.cols * cellPx);
      const h = Math.ceil(res.rows * cellPx * aspect);
      return w * h <= PREVIEW_MAX_PIXELS && w <= PREVIEW_MAX_SIDE && h <= PREVIEW_MAX_SIDE;
    };
    // Сначала пробуем удвоенную плотность (чёткость на retina и при масштабе 100%),
    // затем обычную; если и так не влезаем в лимиты — уменьшаем ячейку.
    let scale = 2;
    while (scale > 1 && !fits(logical * scale)) scale -= 1;
    while (logical > 2 && !fits(logical * scale)) logical -= 1;

    drawAsciiToCanvas(canvas, res, s, logical * scale, 0, metrics);
    canvas.style.width = res.cols * logical + 'px';
    els.hScrollHint.hidden = !(res.cols * logical > avail + 1);
  }

  function setupResizeObserver() {
    if (typeof ResizeObserver !== 'function') return;
    let raf = 0;
    const observer = new ResizeObserver(() => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (!state.result) return;
        // Реагируем только на реальное изменение ширины сцены, иначе возможны
        // «качели»: пересчёт → скроллбар → новый размер.
        if (els.stage.clientWidth === appliedStageWidth) return;
        layoutResultContent();
      });
    });
    observer.observe(els.stage);
  }

  // =========================================================================
  // 12. Загрузка изображения: файл, drag & drop, буфер обмена, примеры
  // =========================================================================

  function looksLikeImage(file) {
    if (!file) return false;
    if (file.type && file.type.indexOf('image/') === 0) return true;
    if (IMAGE_EXT_RE.test(file.name || '')) return true;
    return !file.type; // тип неизвестен — попробуем открыть, ошибку поймает onerror
  }

  function showUploadError(message) {
    els.uploadError.textContent = message;
    els.uploadError.hidden = false;
  }

  function clearUploadError() {
    els.uploadError.hidden = true;
    els.uploadError.textContent = '';
  }

  function isSvgFile(file) {
    if (!file) return false;
    if (file.type && file.type.indexOf('svg') !== -1) return true;
    return /\.svg$/i.test(file.name || '');
  }

  // Длина из атрибута width/height в SVG: «120», «120px», «10cm»… Проценты и
  // относительные единицы не годятся — возвращаем 0.
  function parseSvgLength(raw) {
    if (!raw) return 0;
    const m = /^\s*([\d.]+)\s*(px|pt|pc|cm|mm|in)?\s*$/i.exec(raw);
    if (!m) return 0;
    const value = Number(m[1]);
    if (!Number.isFinite(value) || value <= 0) return 0;
    const unit = (m[2] || 'px').toLowerCase();
    const k = unit === 'pt' ? 4 / 3 : unit === 'pc' ? 16 : unit === 'cm' ? 96 / 2.54 : unit === 'mm' ? 96 / 25.4 : unit === 'in' ? 96 : 1;
    return value * k;
  }

  // Реальное соотношение сторон SVG по его исходнику: viewBox, иначе width/height.
  // Нужно для SVG без собственных размеров (только viewBox), которые браузер
  // иначе растрирует в произвольные 300×150 и картинка искажается.
  async function detectSvgAspect(file) {
    if (typeof DOMParser !== 'function' || typeof file.text !== 'function') return 0;
    try {
      const text = await file.text();
      const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
      if (!doc || doc.getElementsByTagName('parsererror').length) return 0;
      const svg = doc.documentElement;
      if (!svg || String(svg.nodeName).toLowerCase() !== 'svg') return 0;
      const vb = svg.getAttribute('viewBox');
      if (vb) {
        const parts = vb.trim().split(/[\s,]+/).map(Number);
        if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) return parts[2] / parts[3];
      }
      const w = parseSvgLength(svg.getAttribute('width'));
      const h = parseSvgLength(svg.getAttribute('height'));
      if (w > 0 && h > 0) return w / h;
      return 0;
    } catch (err) {
      return 0;
    }
  }

  // Дорисовка SVG (и прочих картинок без собственных размеров) в canvas с
  // сохранением реальных пропорций.
  async function finishVectorLoad(img, file, previewUrl, name, token, natW, natH) {
    const aspect = await detectSvgAspect(file);
    if (token !== loadToken) {
      URL.revokeObjectURL(previewUrl);
      return;
    }
    const naturalAspect = natW > 0 && natH > 0 ? natW / natH : 0;
    if (!aspect) {
      if (natW > 0 && natH > 0) {
        setImage(img, natW, natH, name, previewUrl);
        return;
      }
      // Пропорции узнать не удалось (не SVG или нет viewBox/размеров) — 4:3.
      const cw = 1200;
      const ch = 900;
      rasterizeToCanvas(img, cw, ch, previewUrl, name, token);
      return;
    }
    if (naturalAspect && Math.abs(naturalAspect - aspect) / aspect < 0.02) {
      setImage(img, natW, natH, name, previewUrl);
      return;
    }
    // Растрируем в разумный размер с наибольшей стороной 1600 px.
    const MAX = 1600;
    let cw;
    let ch;
    if (aspect >= 1) {
      cw = MAX;
      ch = Math.max(1, Math.round(MAX / aspect));
    } else {
      ch = MAX;
      cw = Math.max(1, Math.round(MAX * aspect));
    }
    rasterizeToCanvas(img, cw, ch, previewUrl, name, token);
  }

  function rasterizeToCanvas(img, cw, ch, previewUrl, name, token) {
    if (token !== loadToken) {
      URL.revokeObjectURL(previewUrl);
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no ctx');
      ctx.drawImage(img, 0, 0, cw, ch);
    } catch (err) {
      URL.revokeObjectURL(previewUrl);
      showUploadError('Не получилось открыть картинку. Попробуйте другой файл.');
      return;
    }
    setImage(canvas, cw, ch, name, previewUrl);
  }

  function updateHugeImageNote(width, height) {
    const pixels = width * height;
    if (pixels > HUGE_IMAGE_PIXELS) {
      const mp = (Math.round(pixels / 1e5) / 10).toFixed(1).replace('.', ',');
      els.uploadNote.textContent = 'Фото очень большое (' + mp + ' Мп): обработка может занять несколько секунд, '
        + 'а браузер — ограничить размер. Если что-то тормозит, уменьшите ширину в символах.';
      els.uploadNote.hidden = false;
    } else {
      els.uploadNote.hidden = true;
      els.uploadNote.textContent = '';
    }
  }

  function loadFromFile(file) {
    if (!file) return;
    if (!looksLikeImage(file)) {
      showUploadError('Это не похоже на изображение. Подойдут PNG, JPG, WebP, GIF, BMP или SVG.');
      return;
    }
    // Новый запрос отменяет все предыдущие незавершённые загрузки.
    const token = ++loadToken;
    const name = file.name || 'Картинка из буфера';
    const previewUrl = URL.createObjectURL(file);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (token !== loadToken) {
        URL.revokeObjectURL(previewUrl);
        return;
      }
      const w = img.naturalWidth || 0;
      const h = img.naturalHeight || 0;
      if (isSvgFile(file)) {
        // У SVG браузеры по-разному определяют размеры — сверяемся с исходником.
        finishVectorLoad(img, file, previewUrl, name, token, w, h);
        return;
      }
      if (w > 0 && h > 0) {
        setImage(img, w, h, name, previewUrl);
        return;
      }
      finishVectorLoad(img, file, previewUrl, name, token, w, h);
    };
    img.onerror = () => {
      URL.revokeObjectURL(previewUrl);
      if (token !== loadToken) return;
      showUploadError('Файл не открылся: возможно, он повреждён или это не картинка.');
    };
    img.src = previewUrl;
  }

  function setImage(source, width, height, name, previewUrl) {
    if (state.previewUrl && state.previewUrl.indexOf('blob:') === 0 && state.previewUrl !== previewUrl) {
      URL.revokeObjectURL(state.previewUrl);
    }
    state.source = source;
    state.sourceW = width;
    state.sourceH = height;
    state.previewUrl = previewUrl || '';
    clearUploadError();

    els.sourceImage.src = previewUrl;
    els.sourceImage.alt = 'Превью: ' + name;
    els.sourceName.textContent = name;
    els.sourceDims.textContent = width + ' × ' + height + ' px';
    els.sourcePreview.hidden = false;
    els.resultPanel.classList.add('has-result');
    updateHugeImageNote(width, height);

    renderNow();
    maybeScrollToResult();
  }

  function clearImage() {
    loadToken += 1; // отменяем незавершённые загрузки
    if (renderTimer) {
      clearTimeout(renderTimer);
      renderTimer = 0;
    }
    if (state.previewUrl && state.previewUrl.indexOf('blob:') === 0) {
      URL.revokeObjectURL(state.previewUrl);
    }
    state.source = null;
    state.sourceW = 0;
    state.sourceH = 0;
    state.previewUrl = '';
    state.result = null;
    renderFailed = false;

    els.sourceImage.removeAttribute('src');
    els.sourcePreview.hidden = true;
    els.uploadNote.hidden = true;
    els.uploadNote.textContent = '';
    els.resultPanel.classList.remove('has-result');
    els.emptyState.hidden = false;
    els.stageView.hidden = true;
    els.toolbar.hidden = true;
    els.sizeCounter.textContent = '—';
    els.resultNote.hidden = true;
    els.resultNote.textContent = '';
    els.hScrollHint.hidden = true;
    els.asciiPre.textContent = '';
    els.asciiText.hidden = true;
    els.asciiCanvas.hidden = true;
    els.stage.style.background = '';
    clearUploadError();
  }

  function maybeScrollToResult() {
    if (typeof window.matchMedia !== 'function') return;
    if (!window.matchMedia('(max-width: 840px)').matches) return;
    if (typeof els.resultPanel.scrollIntoView !== 'function') return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    els.resultPanel.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  }

  function onExampleClick(e) {
    const btn = e.target && e.target.closest ? e.target.closest('.example') : null;
    if (!btn || !els.examples.contains(btn)) return;
    const ex = EXAMPLES.find((item) => item.id === btn.getAttribute('data-example'));
    if (!ex || !ex.source) {
      showUploadError('Пример не получилось нарисовать. Попробуйте загрузить своё фото.');
      return;
    }
    loadToken += 1; // пример отменяет незавершённую загрузку файла
    setImage(ex.source, ex.source.width, ex.source.height, 'Пример: ' + ex.label.toLowerCase(), ex.thumbUrl);
  }

  function findImageInClipboard(cd) {
    if (cd.items) {
      for (let i = 0; i < cd.items.length; i++) {
        const item = cd.items[i];
        if (item.kind === 'file' && item.type && item.type.indexOf('image/') === 0) {
          const file = item.getAsFile();
          if (file) return file;
        }
      }
    }
    if (cd.files) {
      for (let i = 0; i < cd.files.length; i++) {
        const file = cd.files[i];
        if (file && file.type && file.type.indexOf('image/') === 0) return file;
      }
    }
    return null;
  }

  function onPaste(e) {
    const cd = e.clipboardData;
    if (!cd) return;
    const file = findImageInClipboard(cd);
    if (!file) return;
    e.preventDefault();
    loadFromFile(file);
  }

  async function pasteFromClipboard() {
    if (!navigator.clipboard || typeof navigator.clipboard.read !== 'function') {
      showUploadError('Этот браузер не умеет читать буфер по кнопке. Нажмите Ctrl+V — вставка с клавиатуры работает.');
      return;
    }
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find((t) => t.indexOf('image/') === 0);
        if (type) {
          const blob = await item.getType(type);
          loadFromFile(blob);
          return;
        }
      }
      showUploadError('В буфере нет картинки. Скопируйте изображение и попробуйте снова.');
    } catch (err) {
      const name = err && err.name;
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        showUploadError('Браузер не дал доступ к буферу. Разрешите чтение в настройках сайта или просто нажмите Ctrl+V.');
      } else {
        showUploadError('Не получилось прочитать буфер. Попробуйте нажать Ctrl+V.');
      }
    }
  }

  function dragHasFiles(e) {
    const dt = e.dataTransfer;
    if (!dt || !dt.types) return false;
    for (let i = 0; i < dt.types.length; i++) {
      if (dt.types[i] === 'Files') return true;
    }
    return false;
  }

  function pickDroppedFile(dt) {
    if (!dt) return null;
    if (dt.files && dt.files.length) {
      for (let i = 0; i < dt.files.length; i++) {
        if (looksLikeImage(dt.files[i])) return dt.files[i];
      }
      return dt.files[0];
    }
    if (dt.items) {
      for (let i = 0; i < dt.items.length; i++) {
        const item = dt.items[i];
        if (item.kind === 'file') {
          const file = item.getAsFile();
          if (file && looksLikeImage(file)) return file;
        }
      }
    }
    return null;
  }

  function bindDragAndDrop() {
    let depth = 0;
    const highlight = (on) => els.dropzone.classList.toggle('is-dragover', on);

    window.addEventListener('dragenter', (e) => {
      if (!dragHasFiles(e)) return;
      e.preventDefault();
      depth += 1;
      highlight(true);
    });

    window.addEventListener('dragover', (e) => {
      if (!dragHasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      if (depth === 0) {
        depth = 1;
        highlight(true);
      }
    });

    window.addEventListener('dragleave', (e) => {
      if (!dragHasFiles(e) && e.relatedTarget !== null) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0 || e.relatedTarget === null) {
        depth = 0;
        highlight(false);
      }
    });

    window.addEventListener('drop', (e) => {
      if (!dragHasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      highlight(false);
      const file = pickDroppedFile(e.dataTransfer);
      if (file) loadFromFile(file);
      else showUploadError('В перетащенных файлах не нашлось картинки.');
    });
  }

  function bindUpload() {
    els.dropzone.addEventListener('click', () => els.fileInput.click());
    els.dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        els.fileInput.click();
      }
    });
    els.fileInput.addEventListener('change', () => {
      const file = els.fileInput.files && els.fileInput.files[0];
      els.fileInput.value = ''; // чтобы можно было выбрать тот же файл ещё раз
      if (file) loadFromFile(file);
    });
    els.pasteBtn.addEventListener('click', pasteFromClipboard);
    els.resetPhotoBtn.addEventListener('click', clearImage);
    els.examples.addEventListener('click', onExampleClick);
    document.addEventListener('paste', onPaste);
    bindDragAndDrop();
  }

  // =========================================================================
  // 13. Действия с результатом: копирование, скачивание, тост
  // =========================================================================

  function showToast(message) {
    els.toast.textContent = message;
    els.toast.classList.add('is-visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastTimer = 0;
      els.toast.classList.remove('is-visible');
    }, 2400);
  }

  function legacyCopy(text) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (err) {
      ok = false;
    }
    area.remove();
    return ok;
  }

  // Запасной вариант, если скопировать не вышло: выделяем текст, чтобы
  // пользователь мог нажать Ctrl+C.
  function selectResultText() {
    const pre = els.asciiPre;
    if (els.asciiText.hidden) return false;
    try {
      const range = document.createRange();
      range.selectNodeContents(pre);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return true;
    } catch (err) {
      return false;
    }
  }

  async function copyText() {
    if (!state.result) return;
    const text = state.result.text;
    let ok = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch (err) {
      ok = false;
    }
    if (!ok) ok = legacyCopy(text);
    if (ok) {
      showToast('Скопировано');
    } else if (selectResultText()) {
      showToast('Не получилось скопировать само — текст выделен, нажмите Ctrl+C');
    } else {
      showToast('Не получилось скопировать — переключитесь в Ч/б и скопируйте текст вручную');
    }
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function downloadTxt() {
    if (!state.result) return;
    const blob = new Blob([state.result.text + '\n'], { type: 'text/plain;charset=utf-8' });
    downloadBlob(blob, 'ascii-art.txt');
  }

  function setPngBusy(busy) {
    pngBusy = busy;
    els.downloadPngBtn.disabled = busy;
  }

  // Экспорт PNG: берём снимок настроек из результата (res.settings), а не
  // текущие значения ползунков. Ограничиваем и площадь (≤ 16 Мп), и каждую
  // сторону (≤ 8192 px), чтобы canvas не оказался пустым в Safari/iOS.
  function downloadPng() {
    if (!state.result || pngBusy) return;
    const res = state.result;
    const s = res.settings;
    const aspect = metrics.cellAspect * s.lineHeight;
    const padOf = (cw) => Math.max(8, Math.round(cw * 1.25));
    const sizeOf = (cw) => {
      const pad = padOf(cw);
      return {
        pad,
        w: Math.ceil(res.cols * cw + pad * 2),
        h: Math.ceil(res.rows * cw * aspect + pad * 2),
      };
    };
    let cellW = clamp(Math.floor(4096 / res.cols), 6, 20);
    let box = sizeOf(cellW);
    while (cellW > 4 && (box.w > EXPORT_MAX_SIDE || box.h > EXPORT_MAX_SIDE || box.w * box.h > EXPORT_MAX_PIXELS)) {
      cellW -= 1;
      box = sizeOf(cellW);
    }
    const canvas = document.createElement('canvas');
    try {
      drawAsciiToCanvas(canvas, res, s, cellW, box.pad, metrics);
    } catch (err) {
      showToast('Не получилось собрать PNG');
      return;
    }
    if (typeof canvas.toBlob !== 'function') {
      showToast('Этот браузер не умеет сохранять PNG');
      return;
    }
    setPngBusy(true);
    showToast('Готовлю PNG…');
    try {
      canvas.toBlob((blob) => {
        setPngBusy(false);
        if (blob) {
          downloadBlob(blob, 'ascii-art.png');
          showToast('PNG сохранён');
        } else {
          showToast('Не получилось собрать PNG');
        }
      }, 'image/png');
    } catch (err) {
      setPngBusy(false);
      showToast('Не получилось собрать PNG');
    }
  }

  // =========================================================================
  // 14. Панель настроек
  // =========================================================================

  // Пресет «активен», только если все его поля совпадают с текущими настройками.
  function presetMatches(preset) {
    const s = state.settings;
    const keys = Object.keys(preset);
    for (let i = 0; i < keys.length; i++) {
      if (s[keys[i]] !== preset[keys[i]]) return false;
    }
    return true;
  }

  function syncPresetState() {
    const buttons = els.presetRow.querySelectorAll('[data-preset]');
    for (let i = 0; i < buttons.length; i++) {
      const btn = buttons[i];
      const preset = PRESETS[btn.getAttribute('data-preset')];
      const active = !!preset && presetMatches(preset);
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  // Любая правка настроек: подсветка пресета + отложенная перерисовка.
  function onSettingsChanged() {
    syncPresetState();
    scheduleRender();
  }

  function applySettingsToControls() {
    const s = state.settings;
    els.rampSelect.value = s.ramp === 'custom' || RAMPS[s.ramp] ? s.ramp : 'classic';
    els.customRamp.value = s.customRamp;
    els.widthRange.value = String(s.width);
    els.widthNumber.value = String(s.width);
    els.brightness.value = String(s.brightness);
    els.brightnessOut.textContent = formatSigned(s.brightness);
    els.contrast.value = String(s.contrast);
    els.contrastOut.textContent = formatSigned(s.contrast);
    els.gamma.value = String(s.gamma);
    els.gammaOut.textContent = formatFixed2(s.gamma);
    els.sharpen.value = String(s.sharpen);
    els.sharpenOut.textContent = formatFixed2(s.sharpen);
    els.colorMode.value = s.colorMode;
    els.darkBg.checked = s.darkBg;
    els.invert.checked = s.invert;
    els.lineHeight.value = String(s.lineHeight);
    els.lineHeightOut.textContent = formatFixed2(s.lineHeight);
    els.smooth.checked = s.smooth;
    syncPresetState();
  }

  function syncCustomRampVisibility() {
    els.customRampField.hidden = state.settings.ramp !== 'custom';
  }

  function bindSlider(input, output, key, format, parse) {
    input.addEventListener('input', () => {
      const value = parse(input.value);
      state.settings[key] = value;
      output.textContent = format(value);
      onSettingsChanged();
    });
  }

  function bindControls() {
    // Набор символов
    els.rampSelect.addEventListener('change', () => {
      state.settings.ramp = els.rampSelect.value;
      syncCustomRampVisibility();
      onSettingsChanged();
    });
    els.customRamp.addEventListener('input', () => {
      state.settings.customRamp = els.customRamp.value;
      onSettingsChanged();
    });

    // Ширина: слайдер и числовое поле синхронизированы
    els.widthRange.addEventListener('input', () => {
      const v = clamp(Math.round(Number(els.widthRange.value)) || DEFAULT_SETTINGS.width, WIDTH_MIN, WIDTH_MAX);
      state.settings.width = v;
      els.widthNumber.value = String(v);
      onSettingsChanged();
    });
    els.widthNumber.addEventListener('input', () => {
      const raw = Number(els.widthNumber.value);
      if (!Number.isFinite(raw)) return;
      const v = Math.round(raw);
      if (v < WIDTH_MIN || v > WIDTH_MAX) return; // не мешаем печатать
      state.settings.width = v;
      els.widthRange.value = String(v);
      onSettingsChanged();
    });
    els.widthNumber.addEventListener('change', () => {
      const raw = Number(els.widthNumber.value);
      const v = clamp(Number.isFinite(raw) ? Math.round(raw) : DEFAULT_SETTINGS.width, WIDTH_MIN, WIDTH_MAX);
      state.settings.width = v;
      els.widthNumber.value = String(v);
      els.widthRange.value = String(v);
      onSettingsChanged();
    });

    // Слайдеры с выводом значения
    bindSlider(els.brightness, els.brightnessOut, 'brightness', formatSigned, parseClamped(0, -100, 100, true));
    bindSlider(els.contrast, els.contrastOut, 'contrast', formatSigned, parseClamped(0, -100, 100, true));
    bindSlider(els.gamma, els.gammaOut, 'gamma', formatFixed2, parseClamped(1, 0.4, 2.2, false));
    bindSlider(els.sharpen, els.sharpenOut, 'sharpen', formatFixed2, parseClamped(0, 0, 2, false));
    bindSlider(els.lineHeight, els.lineHeightOut, 'lineHeight', formatFixed2, parseClamped(1, 0.7, 1.4, false));

    // Цвет и переключатели
    els.colorMode.addEventListener('change', () => {
      state.settings.colorMode = els.colorMode.value;
      onSettingsChanged();
    });
    els.darkBg.addEventListener('change', () => {
      state.settings.darkBg = els.darkBg.checked;
      onSettingsChanged();
    });
    els.invert.addEventListener('change', () => {
      state.settings.invert = els.invert.checked;
      onSettingsChanged();
    });
    els.smooth.addEventListener('change', () => {
      state.settings.smooth = els.smooth.checked;
      onSettingsChanged();
    });

    // Пресеты
    els.presetRow.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('[data-preset]') : null;
      if (!btn || !els.presetRow.contains(btn)) return;
      applyPreset(btn.getAttribute('data-preset'));
      showToast('Пресет «' + btn.textContent.trim() + '» применён');
    });

    // Сброс настроек
    els.resetSettingsBtn.addEventListener('click', () => {
      Object.assign(state.settings, DEFAULT_SETTINGS);
      applySettingsToControls();
      syncCustomRampVisibility();
      scheduleRender();
      showToast('Настройки сброшены');
    });

    // Действия с результатом
    els.copyBtn.addEventListener('click', copyText);
    els.downloadTxtBtn.addEventListener('click', downloadTxt);
    els.downloadPngBtn.addEventListener('click', downloadPng);

    // На мобильных результат «прилипает» сверху, а настройки едут под ним:
    // не даём фокусу (Tab, тап) спрятаться за превью.
    els.settingsPanel.addEventListener('focusin', keepFocusedControlVisible);
  }

  function keepFocusedControlVisible(e) {
    const target = e.target;
    if (!target || typeof target.getBoundingClientRect !== 'function') return;
    if (!els.resultPanel.classList.contains('has-result')) return;
    if (window.getComputedStyle(els.resultPanel).position !== 'sticky') return;
    const r = target.getBoundingClientRect();
    const res = els.resultPanel.getBoundingClientRect();
    if (r.top < res.bottom + 8 && r.bottom > res.top) {
      window.scrollBy(0, r.top - res.bottom - 12);
    }
  }

  function applyPreset(name) {
    const preset = PRESETS[name];
    if (!preset) return;
    Object.assign(state.settings, preset);
    applySettingsToControls();
    syncCustomRampVisibility();
    scheduleRender();
  }

  // =========================================================================
  // 15. Запуск
  // =========================================================================

  function start() {
    els = {
      dropzone: document.getElementById('dropzone'),
      fileInput: document.getElementById('fileInput'),
      pasteBtn: document.getElementById('pasteBtn'),
      uploadError: document.getElementById('uploadError'),
      uploadNote: document.getElementById('uploadNote'),
      sourcePreview: document.getElementById('sourcePreview'),
      sourceImage: document.getElementById('sourceImage'),
      sourceName: document.getElementById('sourceName'),
      sourceDims: document.getElementById('sourceDims'),
      resetPhotoBtn: document.getElementById('resetPhotoBtn'),
      examples: document.getElementById('examples'),
      resultPanel: document.getElementById('result'),
      sizeCounter: document.getElementById('sizeCounter'),
      toolbar: document.getElementById('toolbar'),
      copyBtn: document.getElementById('copyBtn'),
      downloadTxtBtn: document.getElementById('downloadTxtBtn'),
      downloadPngBtn: document.getElementById('downloadPngBtn'),
      stage: document.getElementById('stage'),
      emptyState: document.getElementById('emptyState'),
      stageView: document.getElementById('stageView'),
      asciiText: document.getElementById('asciiText'),
      asciiPre: document.getElementById('asciiPre'),
      asciiCanvas: document.getElementById('asciiCanvas'),
      resultNote: document.getElementById('resultNote'),
      hScrollHint: document.getElementById('hScrollHint'),
      settingsPanel: document.getElementById('settings'),
      resetSettingsBtn: document.getElementById('resetSettingsBtn'),
      presetRow: document.getElementById('presetRow'),
      rampSelect: document.getElementById('rampSelect'),
      customRampField: document.getElementById('customRampField'),
      customRamp: document.getElementById('customRamp'),
      widthRange: document.getElementById('widthRange'),
      widthNumber: document.getElementById('widthNumber'),
      brightness: document.getElementById('brightness'),
      brightnessOut: document.getElementById('brightnessOut'),
      contrast: document.getElementById('contrast'),
      contrastOut: document.getElementById('contrastOut'),
      gamma: document.getElementById('gamma'),
      gammaOut: document.getElementById('gammaOut'),
      sharpen: document.getElementById('sharpen'),
      sharpenOut: document.getElementById('sharpenOut'),
      colorMode: document.getElementById('colorMode'),
      lineHeight: document.getElementById('lineHeight'),
      lineHeightOut: document.getElementById('lineHeightOut'),
      invert: document.getElementById('invert'),
      darkBg: document.getElementById('darkBg'),
      smooth: document.getElementById('smooth'),
      toast: document.getElementById('toast'),
    };

    metrics = measureFontMetrics();
    buildExamples();
    bindControls();
    bindUpload();
    applySettingsToControls();
    syncCustomRampVisibility();
    setupResizeObserver();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
  }
})();
