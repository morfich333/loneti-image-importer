// ==UserScript==
// @name         Loneti.ru — Импортер картинок на холст
// @namespace    https://loneti.ru/
// @version      1.0.0
// @description  Мгновенный и настраиваемый импорт изображений на холст loneti.ru (файл, Drag & Drop, Ctrl+V) с предпросмотром, подгонкой, слоями и удалением белого фона.
// @author       morfich333
// @license      MIT
// @homepageURL  https://github.com/morfich333/loneti-image-importer
// @supportURL   https://github.com/morfich333/loneti-image-importer/issues
// @match        https://loneti.ru/*
// @match        https://*.loneti.ru/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const APP_KEY = '__lonetiImporterInstalled';
  if (window[APP_KEY]) return;
  window[APP_KEY] = true;

  // =========================================================================
  // 1. Перехват экземпляра движка холста Loneti (Ur / Dr extends Ee)
  // =========================================================================
  let capturedApp = null;
  const origObjectCreate = Object.create;

  Object.create = function (proto) {
    const result = origObjectCreate.apply(this, arguments);
    if (
      proto &&
      typeof proto === 'object' &&
      typeof proto.initWorkCanvas === 'function' &&
      typeof proto.updateArtCanvas === 'function' &&
      typeof proto.init === 'function' &&
      !proto.__lonetiImpHooked
    ) {
      proto.__lonetiImpHooked = true;
      const origInit = proto.init;
      proto.init = function (...args) {
        capturedApp = this;
        window.__lonetiApp = this;
        // Восстанавливаем Object.create сразу после перехвата
        if (Object.create !== origObjectCreate) {
          Object.create = origObjectCreate;
        }
        if (ui && ui.hookWarn) {
          ui.hookWarn.style.display = 'none';
        }
        return origInit.apply(this, args);
      };
    }
    return result;
  };

  // =========================================================================
  // 2. Состояние импортера
  // =========================================================================
  const state = {
    isOpen: false,
    miniMode: false,
    img: null,
    processedCanvas: null, // кэш для режима удаления белого фона
    fileName: '',
    objectUrl: null,

    // Параметры трансформации в координатах документа (холста)
    x: 0, // смещение центра картинки от центра холста или координата центра
    y: 0,
    scale: 1,
    rotation: 0, // градусы
    flipX: false,
    flipY: false,
    opacity: 100,

    // Опции импорта
    newLayer: true,
    clearLayer: false,
    pixelArt: false,
    removeWhite: false,
    whiteThreshold: 240,
    instantMode: false,
    dragOnCanvas: true,
    fitMode: 'contain',
    lastFitMode: 'contain',
  };

  const PREFS_KEY = 'lt_imp_prefs_v1';
  function loadPrefs() {
    try {
      const raw = window.localStorage.getItem(PREFS_KEY);
      if (!raw) return;
      const p = JSON.parse(raw);
      if (typeof p.newLayer === 'boolean') state.newLayer = p.newLayer;
      if (typeof p.pixelArt === 'boolean') state.pixelArt = p.pixelArt;
      if (typeof p.instantMode === 'boolean') state.instantMode = p.instantMode;
      if (typeof p.dragOnCanvas === 'boolean') state.dragOnCanvas = p.dragOnCanvas;
      if (['contain', 'cover', 'stretch', 'original'].includes(p.lastFitMode)) {
        state.lastFitMode = p.lastFitMode;
        state.fitMode = p.lastFitMode;
      }
    } catch (_) {}
  }

  function savePrefs() {
    try {
      window.localStorage.setItem(
        PREFS_KEY,
        JSON.stringify({
          newLayer: state.newLayer,
          pixelArt: state.pixelArt,
          instantMode: state.instantMode,
          dragOnCanvas: state.dragOnCanvas,
          lastFitMode: state.lastFitMode,
        })
      );
    } catch (_) {}
  }

  loadPrefs();

  let ui = null;
  let previewCanvas = null;
  let previewCtx = null;
  let rafId = null;

  // =========================================================================
  // 3. Ожидание готовности DOM холста
  // =========================================================================
  function waitForCanvasPage() {
    const tryMount = () => {
      const workCanvas = document.querySelector('.js--work-canvas');
      const containerWork = document.querySelector('.js--container-work-canvas');
      if (!workCanvas || !containerWork) return false;
      initUI(workCanvas, containerWork);
      return true;
    };

    if (tryMount()) return;

    const observer = new MutationObserver(() => {
      if (tryMount()) observer.disconnect();
    });

    const startObserve = () => {
      if (tryMount()) return;
      observer.observe(document.documentElement || document.body, {
        childList: true,
        subtree: true,
      });
      // На обычных страницах сайта (не холст) прекращаем наблюдение через 15 сек
      setTimeout(() => observer.disconnect(), 15000);
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', startObserve, { once: true });
    } else {
      startObserve();
    }
  }

  function getApp() {
    return capturedApp || window.__lonetiApp || null;
  }

  // =========================================================================
  // 4. Работа с изображением и удаление белого фона
  // =========================================================================
  function buildProcessedSource() {
    if (!state.img) {
      state.processedCanvas = null;
      return null;
    }
    if (!state.removeWhite) {
      state.processedCanvas = null;
      return state.img;
    }

    const w = state.img.naturalWidth || state.img.width;
    const h = state.img.naturalHeight || state.img.height;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(state.img, 0, 0, w, h);

    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData.data;
    const thr = Number(state.whiteThreshold) || 240;
    const softBand = 24;

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const minCh = r < g ? (r < b ? r : b) : (g < b ? g : b);
      if (minCh >= thr) {
        data[i + 3] = 0;
      } else if (minCh >= thr - softBand) {
        const factor = (thr - minCh) / softBand;
        data[i + 3] = Math.round(data[i + 3] * factor);
      }
    }

    ctx.putImageData(imgData, 0, 0);
    state.processedCanvas = c;
    return c;
  }

  function getDrawableSource() {
    if (!state.img) return null;
    if (state.removeWhite) {
      return state.processedCanvas || buildProcessedSource();
    }
    return state.img;
  }

  function loadImageFromFile(file) {
    if (!file || !file.type.startsWith('image/')) {
      setStatus('Выберите файл изображения (PNG, JPG, WebP, GIF, SVG).', true);
      return;
    }
    const url = URL.createObjectURL(file);
    loadImageFromUrl(url, file.name || 'image.png', true);
  }

  function loadImageFromUrl(url, name, isObjectUrl) {
    const img = new Image();
    if (!isObjectUrl && !url.startsWith('data:') && !url.startsWith('blob:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => {
      if (state.objectUrl && state.objectUrl !== url) {
        URL.revokeObjectURL(state.objectUrl);
      }
      state.objectUrl = isObjectUrl ? url : null;
      state.img = img;
      state.fileName = name || 'Картинка';
      state.processedCanvas = null;

      applyFitMode(state.lastFitMode, false);
      if (state.removeWhite) buildProcessedSource();
      syncInputsFromState();
      updateFileInfo();

      if (state.instantMode) {
        const ok = applyImageToCanvas();
        if (ok) {
          clearPreviewImage(false);
        }
      } else {
        setStatus('Картинка загружена. Настройте положение и нажмите «Нанести на холст».');
        startPreviewLoop();
      }
    };
    img.onerror = () => {
      if (isObjectUrl) URL.revokeObjectURL(url);
      setStatus(
        'Не удалось загрузить картинку (если это внешняя ссылка — скопируйте картинку и вставьте через Ctrl+V).',
        true
      );
    };
    img.src = url;
  }

  function applyFitMode(mode, resetTransforms = true) {
    state.fitMode = mode;
    if (['contain', 'cover', 'stretch', 'original'].includes(mode)) {
      state.lastFitMode = mode;
    }
    if (!state.img) return;

    const app = getApp();
    const docSize = app ? app.getSizeCanvas() : { width: 840, height: 560 };
    const iw = state.img.naturalWidth || state.img.width;
    const ih = state.img.naturalHeight || state.img.height;
    if (!iw || !ih) return;

    let scale = 1;
    if (mode === 'contain') {
      scale = Math.min(docSize.width / iw, docSize.height / ih);
    } else if (mode === 'cover') {
      scale = Math.max(docSize.width / iw, docSize.height / ih);
    } else if (mode === 'stretch') {
      // Для равномерного UI scale берём ширину; отдельно поддерживаем точное растяжение через scaleX/Y при commit
      scale = Math.min(docSize.width / iw, docSize.height / ih);
    } else {
      scale = 1;
    }

    state.x = Math.round(docSize.width / 2);
    state.y = Math.round(docSize.height / 2);
    state.scale = Number(scale.toFixed(4));

    if (resetTransforms) {
      state.rotation = 0;
      state.flipX = false;
      state.flipY = false;
      state.opacity = 100;
    }
    syncInputsFromState();
  }

  function renderTransformedToCtx(ctx, docW, docH) {
    const src = getDrawableSource();
    if (!src) return;
    const iw = src.naturalWidth || src.width;
    const ih = src.naturalHeight || src.height;
    if (!iw || !ih) return;

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, state.opacity / 100));
    ctx.globalCompositeOperation = 'source-over';
    ctx.imageSmoothingEnabled = !state.pixelArt;
    ctx.imageSmoothingQuality = state.pixelArt ? 'low' : 'high';

    if (state.fitMode === 'stretch' && state.rotation === 0 && !state.flipX && !state.flipY) {
      // Точное заполнение без полей при "Растянуть", если пользователь не вращал вручную
      const sx = docW / iw;
      const sy = docH / ih;
      const cx = state.x;
      const cy = state.y;
      ctx.translate(cx, cy);
      ctx.drawImage(src, -docW / 2, -docH / 2, docW, docH);
    } else if (state.fitMode === 'stretch') {
      const cx = state.x;
      const cy = state.y;
      ctx.translate(cx, cy);
      ctx.rotate((state.rotation * Math.PI) / 180);
      ctx.scale(state.flipX ? -1 : 1, state.flipY ? -1 : 1);
      ctx.drawImage(src, -docW / 2, -docH / 2, docW, docH);
    } else {
      ctx.translate(state.x, state.y);
      ctx.rotate((state.rotation * Math.PI) / 180);
      ctx.scale(state.flipX ? -state.scale : state.scale, state.flipY ? -state.scale : state.scale);
      ctx.drawImage(src, -iw / 2, -ih / 2, iw, ih);
    }
    ctx.restore();
  }

  // =========================================================================
  // 5. Нанесение на реальный холст Loneti + Undo + Cloud/Multiplayer Sync
  // =========================================================================
  function applyImageToCanvas() {
    const app = getApp();
    if (!app) {
      setStatus('Движок холста не перехвачен. Обновите страницу (F5).', true);
      return false;
    }
    if (!state.img) {
      setStatus('Сначала выберите или вставьте картинку.', true);
      return false;
    }

    const myUser = app.users_canvas && app.users_canvas.getMyUser();
    if (!myUser) {
      setStatus('Не найден активный пользователь холста.', true);
      return false;
    }

    const idUser = myUser.getIdUser();
    const { width: docW, height: docH } = app.getSizeCanvas();

    // Подготавливаем оффскрин-холст точного размера документа
    const stampCanvas = document.createElement('canvas');
    stampCanvas.width = docW;
    stampCanvas.height = docH;
    const stampCtx = stampCanvas.getContext('2d');
    renderTransformedToCtx(stampCtx, docW, docH);

    // Определяем целевой слой
    let targetLayer = null;
    const canCreateLayers = !app.lock_history_layer && myUser.events_layer && app.panel_layers;

    if (state.newLayer && canCreateLayers) {
      if (myUser.user_layers.checkMaxLayers()) {
        setStatus('Достигнут лимит слоёв (200). Отключите «Новый слой» или удалите лишние.', true);
        return false;
      }
      myUser.events_layer.clickAddLayer();
      targetLayer = myUser.user_layers.getActiveLayer();
      if (targetLayer && state.fileName) {
        const cleanName = ('Импорт: ' + state.fileName.replace(/\.[^.]+$/, '')).slice(0, 32);
        app.list_layers.changeParamsLayer(idUser, targetLayer.index, { name: cleanName });
      }
    } else {
      targetLayer = myUser.user_layers.getActiveLayer();
      if (!targetLayer) {
        setStatus('Нет активного слоя.', true);
        return false;
      }
      if (app.layer_actions.checkLockLayerAction(idUser, targetLayer.index)) {
        setStatus('Активный слой заблокирован (замок). Снимите блокировку или выберите «На новый слой».', true);
        return false;
      }
      if (state.clearLayer) {
        app.layer_actions.clearCanvas(targetLayer.ctx);
      }
    }

    if (!targetLayer) {
      setStatus('Не удалось получить слой для вставки.', true);
      return false;
    }

    // Отрисовываем через родной action Loneti (обновляет превью слоя и art_canvas)
    app.layer_actions.drawCanvasAction(idUser, targetLayer.index, stampCanvas);

    // Записываем в историю Undo/Redo (Ctrl+Z) + автосохранение в localStorage и на сервер (layer_data)
    myUser.user_events.trigger('save_history');

    // Если открыт общий (мультиплеерный) холст с другими пользователями — шлём актуальное состояние слоя
    try {
      if (
        app.draw_users &&
        app.draw_users.send_actions &&
        app.users_canvas.getCountUsers() > 1
      ) {
        const curState = myUser.states_history.getCurrentState();
        if (curState && curState.data && curState.data.image) {
          const clonedState = {
            type_state: curState.type_state,
            data: Object.assign({}, curState.data),
          };
          app.draw_users.send_actions.userEventAction('history_repeat', clonedState);
        }
      }
    } catch (err) {
      console.warn('[Loneti Importer] Multiplayer sync notice:', err);
    }

    const hiddenWarn = targetLayer.params && targetLayer.params.hide
      ? ' (внимание: целевой слой сейчас скрыт!)'
      : '';
    setStatus(`Готово! Картинка перенесена на холст${hiddenWarn}. Работает Ctrl+Z.`);
    return true;
  }

  // =========================================================================
  // 6. Живой предпросмотр поверх .js--work-canvas
  // =========================================================================
  function ensurePreviewOverlay(containerWork) {
    if (previewCanvas && previewCanvas.isConnected) return;
    previewCanvas = document.createElement('canvas');
    previewCanvas.className = 'lt-imp-preview-canvas';
    containerWork.appendChild(previewCanvas);
    previewCtx = previewCanvas.getContext('2d');
    setupCanvasOverlayInteraction();
  }

  function startPreviewLoop() {
    if (rafId) return;
    const tick = () => {
      if (!state.img || state.instantMode) {
        clearPreviewOverlay();
        rafId = null;
        return;
      }
      drawPreviewFrame();
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  function clearPreviewOverlay() {
    if (previewCanvas && previewCtx) {
      previewCtx.setTransform(1, 0, 0, 1, 0, 0);
      previewCtx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
      previewCanvas.style.pointerEvents = 'none';
    }
  }

  function drawPreviewFrame() {
    const app = getApp();
    const workCanvas = document.querySelector('.js--work-canvas');
    const containerWork = document.querySelector('.js--container-work-canvas');
    if (!workCanvas || !containerWork || !state.img) return;

    ensurePreviewOverlay(containerWork);

    if (previewCanvas.width !== workCanvas.width || previewCanvas.height !== workCanvas.height) {
      previewCanvas.width = workCanvas.width;
      previewCanvas.height = workCanvas.height;
    }

    const interactive = state.dragOnCanvas && (state.isOpen || state.miniMode);
    previewCanvas.style.pointerEvents = interactive ? 'auto' : 'none';
    previewCanvas.style.touchAction = interactive ? 'none' : 'auto';
    previewCanvas.style.cursor = state.dragOnCanvas ? 'move' : 'default';

    const ctx = previewCtx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);

    const docSize = app ? app.getSizeCanvas() : { width: 840, height: 560 };
    if (app && app.transform_canvas) {
      const m = app.transform_canvas.getTransform();
      ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
    }

    // Полупрозрачная картинка вне границ + яркая внутри холста
    ctx.save();
    ctx.globalAlpha = 0.35;
    renderTransformedToCtx(ctx, docSize.width, docSize.height);
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, docSize.width, docSize.height);
    ctx.clip();
    renderTransformedToCtx(ctx, docSize.width, docSize.height);
    ctx.restore();

    // Рамка вокруг картинки в координатах документа
    const src = getDrawableSource();
    const iw = state.fitMode === 'stretch' ? docSize.width : (src.naturalWidth || src.width);
    const ih = state.fitMode === 'stretch' ? docSize.height : (src.naturalHeight || src.height);
    const sc = state.fitMode === 'stretch' ? 1 : state.scale;

    ctx.save();
    ctx.translate(state.x, state.y);
    ctx.rotate((state.rotation * Math.PI) / 180);
    ctx.scale(sc, sc);
    ctx.strokeStyle = '#3b82f6';
    ctx.lineWidth = Math.max(1, 1.5 / (sc * (app?.transform_canvas?.getZoom() || 1)));
    ctx.setLineDash([6 / sc, 4 / sc]);
    ctx.strokeRect(-iw / 2, -ih / 2, iw, ih);
    ctx.restore();
  }

  function setupCanvasOverlayInteraction() {
    const activePointers = new Map();
    let mode = null; // 'pan' | 'pinch'
    let startDoc = null;
    let startPos = null;
    let pinchStartDist = 0;
    let pinchStartScale = 1;
    let pinchStartCenter = null;

    function getPinchState() {
      const pts = [...activePointers.values()];
      const dx = pts[1].clientX - pts[0].clientX;
      const dy = pts[1].clientY - pts[0].clientY;
      const dist = Math.hypot(dx, dy) || 1;
      const midEvt = {
        pageX: (pts[0].pageX + pts[1].pageX) / 2,
        pageY: (pts[0].pageY + pts[1].pageY) / 2,
        pointerType: 'touch',
      };
      const app = getApp();
      const centerDoc = app ? app.transformCoords(midEvt) : { x: state.x, y: state.y };
      return { dist, centerDoc };
    }

    previewCanvas.addEventListener('pointerdown', (e) => {
      if (!state.img || !state.dragOnCanvas) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const app = getApp();
      if (!app) return;
      e.preventDefault();
      e.stopPropagation();

      activePointers.set(e.pointerId, {
        clientX: e.clientX,
        clientY: e.clientY,
        pageX: e.pageX,
        pageY: e.pageY,
      });
      try {
        previewCanvas.setPointerCapture(e.pointerId);
      } catch (_) {}

      if (activePointers.size === 1) {
        mode = 'pan';
        startDoc = app.transformCoords(e);
        startPos = { x: state.x, y: state.y };
      } else if (activePointers.size >= 2) {
        mode = 'pinch';
        if (state.fitMode === 'stretch') state.fitMode = 'custom';
        const p = getPinchState();
        pinchStartDist = p.dist;
        pinchStartScale = state.scale;
        pinchStartCenter = p.centerDoc;
        startPos = { x: state.x, y: state.y };
      }
    });

    previewCanvas.addEventListener('pointermove', (e) => {
      if (!activePointers.has(e.pointerId)) return;
      const app = getApp();
      if (!app) return;

      activePointers.set(e.pointerId, {
        clientX: e.clientX,
        clientY: e.clientY,
        pageX: e.pageX,
        pageY: e.pageY,
      });

      if (mode === 'pinch' && activePointers.size >= 2 && pinchStartDist > 0) {
        const p = getPinchState();
        const factor = p.dist / pinchStartDist;
        state.scale = Math.max(0.02, Math.min(20, Number((pinchStartScale * factor).toFixed(4))));
        state.x = Math.round(startPos.x + (p.centerDoc.x - pinchStartCenter.x));
        state.y = Math.round(startPos.y + (p.centerDoc.y - pinchStartCenter.y));
        syncInputsFromState();
      } else if (mode === 'pan' && activePointers.size === 1 && startDoc) {
        const curDoc = app.transformCoords(e);
        state.x = Math.round(startPos.x + (curDoc.x - startDoc.x));
        state.y = Math.round(startPos.y + (curDoc.y - startDoc.y));
        syncInputsFromState();
      }
    });

    const stopPointer = (e) => {
      activePointers.delete(e.pointerId);
      try {
        previewCanvas.releasePointerCapture(e.pointerId);
      } catch (_) {}
      if (activePointers.size === 1) {
        const app = getApp();
        const [rem] = activePointers.values();
        if (app && rem) {
          mode = 'pan';
          startDoc = app.transformCoords({ pageX: rem.pageX, pageY: rem.pageY, pointerType: 'touch' });
          startPos = { x: state.x, y: state.y };
        }
      } else if (activePointers.size === 0) {
        mode = null;
      }
    };
    previewCanvas.addEventListener('pointerup', stopPointer);
    previewCanvas.addEventListener('pointercancel', stopPointer);
    previewCanvas.addEventListener('contextmenu', (e) => e.preventDefault());

    previewCanvas.addEventListener(
      'wheel',
      (e) => {
        if (!state.img || !state.dragOnCanvas) return;
        e.preventDefault();
        e.stopPropagation();
        if (state.fitMode === 'stretch') state.fitMode = 'custom';
        const factor = e.deltaY < 0 ? 1.06 : 1 / 1.06;
        state.scale = Math.max(0.02, Math.min(20, Number((state.scale * factor).toFixed(4))));
        syncInputsFromState();
      },
      { passive: false }
    );
  }

  function clearPreviewImage(resetStatus = true) {
    state.img = null;
    state.processedCanvas = null;
    state.fileName = '';
    if (state.objectUrl) {
      URL.revokeObjectURL(state.objectUrl);
      state.objectUrl = null;
    }
    setMiniMode(false);
    clearPreviewOverlay();
    updateFileInfo();
    if (resetStatus) setStatus('Выберите файл, перетащите картинку или вставьте из буфера.');
  }

  // =========================================================================
  // 7. UI панель и глобальные обработчики (Paste / Drag & Drop / Hotkey)
  // =========================================================================
  function injectStyles() {
    if (document.getElementById('lt-imp-style')) return;
    const style = document.createElement('style');
    style.id = 'lt-imp-style';
    style.textContent = `
      .lt-imp-preview-canvas {
        position: absolute;
        left: 0;
        top: 0;
        width: 100%;
        height: 100%;
        z-index: 5;
        pointer-events: none;
      }
      html.lt-theme-dark .lt-imp-fab,
      html.lt-theme-dark .lt-imp-panel,
      html.lt-theme-dark .lt-imp-minibar {
        filter: invert(1) hue-rotate(180deg) !important;
      }
      .lt-imp-fab {
        position: fixed;
        top: 10px;
        right: 260px;
        z-index: 99998;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 30px;
        padding: 0 11px;
        border: 1px solid rgba(255,255,255,0.1);
        border-radius: 8px;
        background: #141418;
        color: #d4d4dc;
        font: 500 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
        letter-spacing: -0.01em;
        cursor: pointer;
        box-shadow: 0 4px 16px rgba(0,0,0,0.4);
        transition: background 0.15s, border-color 0.15s, color 0.15s;
        user-select: none;
        touch-action: manipulation;
      }
      .lt-imp-fab:hover { background: #1e1e24; color: #ffffff; border-color: rgba(255,255,255,0.2); }
      .lt-imp-fab.lt-imp-fab--active {
        background: #272730;
        color: #ffffff;
        border-color: rgba(255,255,255,0.28);
      }

      .lt-imp-panel {
        position: fixed;
        top: 48px;
        right: 220px;
        width: 288px;
        max-height: calc(100vh - 64px);
        overflow-y: auto;
        z-index: 99999;
        background: #111114;
        color: #e4e4e7;
        border: 1px solid rgba(255,255,255,0.09);
        border-radius: 10px;
        box-shadow: 0 18px 48px rgba(0,0,0,0.68);
        font: 12px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
        display: none;
        user-select: none;
        -webkit-overflow-scrolling: touch;
      }
      .lt-imp-panel.lt-imp-panel--open { display: block; }
      .lt-imp-panel::-webkit-scrollbar { width: 4px; }
      .lt-imp-panel::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.12); border-radius: 99px; }

      .lt-imp-minibar {
        position: fixed;
        left: 50%;
        bottom: 14px;
        transform: translateX(-50%);
        z-index: 99999;
        display: none;
        align-items: center;
        gap: 5px;
        padding: 4px;
        background: #141418;
        border: 1px solid rgba(255,255,255,0.12);
        border-radius: 999px;
        box-shadow: 0 12px 32px rgba(0,0,0,0.65);
        font: 500 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
        color: #e4e4e7;
        max-width: calc(100vw - 16px);
      }
      .lt-imp-minibar.lt-imp-minibar--open { display: inline-flex; }
      .lt-imp-minibar button {
        border: 1px solid transparent;
        background: #1d1d24;
        color: #d4d4dc;
        border-radius: 999px;
        height: 30px;
        padding: 0 12px;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;
      }
      .lt-imp-minibar button:hover { background: #272730; color: #fff; }
      .lt-imp-minibar button.lt-imp-minibar--ok {
        background: #2b2b36;
        border-color: rgba(255,255,255,0.22);
        color: #ffffff;
        font-weight: 600;
      }

      .lt-imp-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 9px 11px;
        border-bottom: 1px solid rgba(255,255,255,0.07);
        cursor: move;
        font-weight: 600;
        font-size: 12px;
        letter-spacing: -0.01em;
        color: #ececf0;
        touch-action: none;
      }
      .lt-imp-header-actions {
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }
      .lt-imp-mini-btn {
        background: #1a1a20;
        border: 1px solid rgba(255,255,255,0.09);
        color: #c8c8d2;
        border-radius: 5px;
        font-size: 11px;
        font-weight: 500;
        height: 22px;
        padding: 0 7px;
        cursor: pointer;
      }
      .lt-imp-mini-btn:hover:not(:disabled) { background: #24242c; color: #fff; }
      .lt-imp-mini-btn:disabled { opacity: 0.35; cursor: not-allowed; }
      .lt-imp-close {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 22px;
        height: 22px;
        background: transparent;
        border: none;
        border-radius: 5px;
        color: #7c7c88;
        font-size: 16px;
        line-height: 1;
        cursor: pointer;
      }
      .lt-imp-close:hover { background: rgba(255,255,255,0.07); color: #ececf0; }

      .lt-imp-body { padding: 10px 11px 11px; display: flex; flex-direction: column; gap: 8px; }

      .lt-imp-dropzone {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 2px;
        border: 1px dashed rgba(255,255,255,0.14);
        border-radius: 8px;
        padding: 11px 10px;
        text-align: center;
        background: #17171c;
        cursor: pointer;
        transition: border-color 0.15s, background 0.15s;
      }
      .lt-imp-dropzone:hover,
      .lt-imp-dropzone.lt-imp-dropzone--drag {
        border-color: rgba(255,255,255,0.35);
        background: #1e1e25;
      }
      .lt-imp-dropzone strong { font-weight: 500; font-size: 12px; color: #ececf0; }
      .lt-imp-dropzone small { color: #7c7c88; font-size: 11px; }

      .lt-imp-paste-row { display: grid; grid-template-columns: auto 1fr; gap: 5px; align-items: stretch; }
      .lt-imp-paste-box {
        display: flex;
        align-items: center;
        justify-content: center;
        border: 1px solid rgba(255,255,255,0.07);
        border-radius: 6px;
        padding: 0 8px;
        font-size: 11px;
        color: #7c7c88;
        background: #17171c;
        outline: none;
        user-select: text;
        -webkit-user-select: text;
        overflow: hidden;
        white-space: nowrap;
      }
      .lt-imp-paste-box:focus { border-color: rgba(255,255,255,0.25); color: #e4e4e7; }
      .lt-imp-paste-box:empty::before { content: attr(data-placeholder); }

      .lt-imp-file-info {
        font-size: 11px;
        color: #c8c8d2;
        background: #17171c;
        border: 1px solid rgba(255,255,255,0.08);
        border-radius: 6px;
        padding: 5px 8px;
        word-break: break-all;
        display: none;
      }

      .lt-imp-warn {
        font-size: 11px;
        color: #f3d28f;
        background: rgba(245, 158, 11, 0.1);
        border: 1px solid rgba(245, 158, 11, 0.25);
        border-radius: 7px;
        padding: 6px 8px;
        display: none;
      }

      .lt-imp-seg {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 2px;
        padding: 2px;
        border-radius: 7px;
        background: #17171c;
        border: 1px solid rgba(255,255,255,0.06);
      }
      .lt-imp-seg .lt-imp-btn {
        border: none;
        background: transparent;
        color: #7c7c88;
        font-size: 11.5px;
        padding: 5px 4px;
        border-radius: 5px;
      }
      .lt-imp-seg .lt-imp-btn:hover { color: #e4e4e7; background: rgba(255,255,255,0.04); }
      .lt-imp-seg .lt-imp-btn.lt-imp-btn--active {
        background: #272730;
        color: #ffffff;
      }

      .lt-imp-row { display: flex; gap: 5px; flex-wrap: wrap; align-items: center; }
      .lt-imp-grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 5px; }
      .lt-imp-numbox {
        display: flex;
        align-items: center;
        gap: 5px;
        background: #17171c;
        border: 1px solid rgba(255,255,255,0.07);
        border-radius: 6px;
        padding: 0 7px;
        height: 27px;
      }
      .lt-imp-numbox:focus-within { border-color: rgba(255,255,255,0.25); }
      .lt-imp-numbox span { font-size: 11px; color: #6e6e78; flex-shrink: 0; }
      .lt-imp-input {
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        background: transparent;
        color: #e4e4e7;
        border: none;
        padding: 0;
        font-size: 11.5px;
        font-variant-numeric: tabular-nums;
      }
      .lt-imp-input:focus { outline: none; }

      .lt-imp-field { display: flex; flex-direction: column; gap: 4px; }
      .lt-imp-field label {
        font-size: 11.5px;
        color: #8b8b97;
        display: flex;
        justify-content: space-between;
        font-variant-numeric: tabular-nums;
      }

      .lt-imp-range {
        -webkit-appearance: none;
        appearance: none;
        width: 100%;
        height: 4px;
        background: rgba(255,255,255,0.12);
        border-radius: 99px;
        outline: none;
        cursor: pointer;
      }
      .lt-imp-range::-webkit-slider-thumb {
        -webkit-appearance: none;
        appearance: none;
        width: 12px;
        height: 12px;
        border-radius: 50%;
        background: #d4d4dc;
        border: 1px solid rgba(0,0,0,0.4);
        cursor: pointer;
      }
      .lt-imp-range::-moz-range-thumb {
        width: 12px;
        height: 12px;
        border-radius: 50%;
        background: #d4d4dc;
        border: 1px solid rgba(0,0,0,0.4);
        cursor: pointer;
      }

      .lt-imp-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: 1;
        padding: 5px 9px;
        border-radius: 6px;
        border: 1px solid rgba(255,255,255,0.08);
        background: #19191f;
        color: #c8c8d2;
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        transition: background 0.12s, border-color 0.12s, color 0.12s;
      }
      .lt-imp-btn:hover { background: #23232b; color: #ffffff; }
      .lt-imp-btn--active {
        background: #272730;
        border-color: rgba(255,255,255,0.24);
        color: #ffffff;
      }
      .lt-imp-btn--primary {
        background: #272730;
        border-color: rgba(255,255,255,0.2);
        color: #f4f4f6;
        font-weight: 600;
        height: 31px;
      }
      .lt-imp-btn--primary:hover:not(:disabled) { background: #32323d; border-color: rgba(255,255,255,0.3); }
      .lt-imp-btn--primary:disabled { opacity: 0.35; cursor: not-allowed; }

      .lt-imp-toggles {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding-top: 4px;
        border-top: 1px solid rgba(255,255,255,0.07);
      }
      .lt-imp-check {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 11.5px;
        color: #b4b4c0;
        cursor: pointer;
        padding: 2px 0;
      }
      .lt-imp-check input {
        -webkit-appearance: none;
        appearance: none;
        position: relative;
        width: 28px;
        height: 16px;
        border-radius: 99px;
        background: #25252d;
        border: 1px solid rgba(255,255,255,0.08);
        cursor: pointer;
        flex-shrink: 0;
        transition: background 0.15s, border-color 0.15s;
      }
      .lt-imp-check input::after {
        content: "";
        position: absolute;
        top: 1.5px;
        left: 2px;
        width: 11px;
        height: 11px;
        border-radius: 50%;
        background: #7c7c88;
        transition: transform 0.15s, background 0.15s;
      }
      .lt-imp-check input:checked {
        background: #3b3b47;
        border-color: rgba(255,255,255,0.25);
      }
      .lt-imp-check input:checked::after {
        transform: translateX(11px);
        background: #f4f4f6;
      }

      .lt-imp-status {
        font-size: 11px;
        color: #6e6e78;
        min-height: 14px;
      }
      .lt-imp-status--err { color: #f87171; }

      @media (max-width: 768px) {
        .lt-imp-fab {
          top: auto;
          bottom: 58px;
          right: 10px;
          height: 34px;
          padding: 0 13px;
          font-size: 12.5px;
          border-radius: 999px;
        }
        .lt-imp-panel {
          top: auto;
          bottom: 8px;
          left: 8px;
          right: 8px;
          width: auto;
          max-height: 62vh;
        }
        .lt-imp-btn { min-height: 33px; font-size: 12px; }
        .lt-imp-numbox { height: 33px; }
        .lt-imp-input { font-size: 13px; }
        .lt-imp-check { min-height: 26px; font-size: 12px; }
      }
    `;
    document.head.appendChild(style);
  }

  function initUI(workCanvas, containerWork) {
    if (ui) return;
    injectStyles();

    const fab = document.createElement('button');
    fab.type = 'button';
    fab.className = 'lt-imp-fab';
    fab.title = 'Импорт (Alt+I)';
    fab.textContent = 'Импорт';

    const panel = document.createElement('div');
    panel.className = 'lt-imp-panel';
    panel.innerHTML = `
      <div class="lt-imp-header" id="lt-imp-drag-handle">
        <span>Импорт на холст</span>
        <div class="lt-imp-header-actions">
          <button type="button" class="lt-imp-mini-btn" id="lt-imp-to-mini" title="Свернуть панель" disabled>На холст</button>
          <button type="button" class="lt-imp-close" title="Закрыть">&times;</button>
        </div>
      </div>
      <div class="lt-imp-body">
        <div class="lt-imp-warn" id="lt-imp-hook-warn">
          Движок холста не перехвачен. Обновите страницу (<b>F5</b>).
        </div>

        <label class="lt-imp-dropzone" id="lt-imp-dropzone">
          <strong>Выбрать файл</strong>
          <small>Перетащите сюда или нажмите Ctrl+V</small>
          <input type="file" id="lt-imp-file" accept="image/*" style="display:none" />
        </label>

        <div class="lt-imp-paste-row">
          <button type="button" class="lt-imp-btn" id="lt-imp-paste-btn" style="flex:0 0 auto">Буфер</button>
          <div class="lt-imp-paste-box" id="lt-imp-paste-box" contenteditable="true" data-placeholder="Удерживайте здесь → Вставить"></div>
        </div>

        <div class="lt-imp-file-info" id="lt-imp-file-info"></div>

        <div class="lt-imp-seg">
          <button type="button" class="lt-imp-btn" data-fit="contain">Вписать</button>
          <button type="button" class="lt-imp-btn" data-fit="cover">Заполнить</button>
          <button type="button" class="lt-imp-btn" data-fit="stretch">Растянуть</button>
          <button type="button" class="lt-imp-btn" data-fit="original">1:1</button>
        </div>

        <div class="lt-imp-grid2">
          <label class="lt-imp-numbox"><span>X</span><input type="number" class="lt-imp-input" id="lt-imp-x" step="1" /></label>
          <label class="lt-imp-numbox"><span>Y</span><input type="number" class="lt-imp-input" id="lt-imp-y" step="1" /></label>
          <label class="lt-imp-numbox"><span>%</span><input type="number" class="lt-imp-input" id="lt-imp-scale" min="1" max="2000" step="1" /></label>
          <label class="lt-imp-numbox"><span>°</span><input type="number" class="lt-imp-input" id="lt-imp-rot" min="-360" max="360" step="1" /></label>
        </div>

        <div class="lt-imp-field">
          <label><span>Непрозрачность</span><span id="lt-imp-opacity-val">100%</span></label>
          <input type="range" class="lt-imp-range" id="lt-imp-opacity" min="1" max="100" value="100" />
        </div>

        <div class="lt-imp-row">
          <button type="button" class="lt-imp-btn" id="lt-imp-flipx">Гориз.</button>
          <button type="button" class="lt-imp-btn" id="lt-imp-flipy">Верт.</button>
          <button type="button" class="lt-imp-btn" id="lt-imp-reset" style="flex:0 0 auto" title="Сбросить трансформацию">Сброс</button>
        </div>

        <div class="lt-imp-toggles">
          <label class="lt-imp-check">
            <span>Сразу на холст (без предпросмотра)</span>
            <input type="checkbox" id="lt-imp-instant" />
          </label>
          <label class="lt-imp-check">
            <span>Двигать пальцем / мышкой на холсте</span>
            <input type="checkbox" id="lt-imp-drag-canvas" checked />
          </label>
          <label class="lt-imp-check" id="lt-imp-newlayer-wrap">
            <span>Создать новый слой</span>
            <input type="checkbox" id="lt-imp-newlayer" checked />
          </label>
          <label class="lt-imp-check" id="lt-imp-clear-wrap" style="display:none">
            <span>Очистить слой перед вставкой</span>
            <input type="checkbox" id="lt-imp-clear" />
          </label>
          <label class="lt-imp-check">
            <span>Пиксель-арт (без сглаживания)</span>
            <input type="checkbox" id="lt-imp-pixel" />
          </label>
          <label class="lt-imp-check">
            <span>Убрать белый фон</span>
            <input type="checkbox" id="lt-imp-remwhite" />
          </label>
        </div>

        <div class="lt-imp-field" id="lt-imp-white-thr-wrap" style="display:none">
          <label><span>Порог белого</span><span id="lt-imp-white-thr-val">240</span></label>
          <input type="range" class="lt-imp-range" id="lt-imp-white-thr" min="150" max="255" value="240" />
        </div>

        <div class="lt-imp-row">
          <button type="button" class="lt-imp-btn lt-imp-btn--primary" id="lt-imp-apply" disabled>
            Нанести на холст
          </button>
          <button type="button" class="lt-imp-btn" id="lt-imp-cancel" style="flex:0 0 auto">
            Отмена
          </button>
        </div>

        <div class="lt-imp-status" id="lt-imp-status">
          Выберите файл, перетащите картинку или вставьте из буфера.
        </div>
      </div>
    `;

    const minibar = document.createElement('div');
    minibar.className = 'lt-imp-minibar';
    minibar.innerHTML = `
      <button type="button" class="lt-imp-minibar--ok" id="lt-imp-mini-apply">Нанести</button>
      <button type="button" id="lt-imp-mini-expand">Параметры</button>
      <button type="button" id="lt-imp-mini-cancel" title="Отменить предпросмотр">&times;</button>
    `;

    document.body.appendChild(fab);
    document.body.appendChild(panel);
    document.body.appendChild(minibar);

    ui = {
      fab,
      panel,
      minibar,
      toMini: panel.querySelector('#lt-imp-to-mini'),
      miniApply: minibar.querySelector('#lt-imp-mini-apply'),
      miniExpand: minibar.querySelector('#lt-imp-mini-expand'),
      miniCancel: minibar.querySelector('#lt-imp-mini-cancel'),
      hookWarn: panel.querySelector('#lt-imp-hook-warn'),
      dropzone: panel.querySelector('#lt-imp-dropzone'),
      fileInput: panel.querySelector('#lt-imp-file'),
      pasteBtn: panel.querySelector('#lt-imp-paste-btn'),
      pasteBox: panel.querySelector('#lt-imp-paste-box'),
      fileInfo: panel.querySelector('#lt-imp-file-info'),
      x: panel.querySelector('#lt-imp-x'),
      y: panel.querySelector('#lt-imp-y'),
      scale: panel.querySelector('#lt-imp-scale'),
      rot: panel.querySelector('#lt-imp-rot'),
      opacity: panel.querySelector('#lt-imp-opacity'),
      opacityVal: panel.querySelector('#lt-imp-opacity-val'),
      flipX: panel.querySelector('#lt-imp-flipx'),
      flipY: panel.querySelector('#lt-imp-flipy'),
      reset: panel.querySelector('#lt-imp-reset'),
      instant: panel.querySelector('#lt-imp-instant'),
      dragCanvas: panel.querySelector('#lt-imp-drag-canvas'),
      newLayerWrap: panel.querySelector('#lt-imp-newlayer-wrap'),
      newLayer: panel.querySelector('#lt-imp-newlayer'),
      clearWrap: panel.querySelector('#lt-imp-clear-wrap'),
      clear: panel.querySelector('#lt-imp-clear'),
      pixel: panel.querySelector('#lt-imp-pixel'),
      remWhite: panel.querySelector('#lt-imp-remwhite'),
      whiteThrWrap: panel.querySelector('#lt-imp-white-thr-wrap'),
      whiteThr: panel.querySelector('#lt-imp-white-thr'),
      whiteThrVal: panel.querySelector('#lt-imp-white-thr-val'),
      apply: panel.querySelector('#lt-imp-apply'),
      cancel: panel.querySelector('#lt-imp-cancel'),
      status: panel.querySelector('#lt-imp-status'),
      fitBtns: [...panel.querySelectorAll('[data-fit]')],
    };

    ui.instant.checked = state.instantMode;
    ui.dragCanvas.checked = state.dragOnCanvas;
    ui.newLayer.checked = state.newLayer;
    ui.clearWrap.style.display = state.newLayer ? 'none' : 'flex';
    ui.pixel.checked = state.pixelArt;
    syncInputsFromState();

    checkHookStatus();
    bindUIEvents(containerWork);
    makePanelDraggable(panel, panel.querySelector('#lt-imp-drag-handle'));
  }

  function checkHookStatus() {
    setTimeout(() => {
      if (!ui) return;
      const app = getApp();
      ui.hookWarn.style.display = app ? 'none' : 'block';
      if (app && app.lock_history_layer) {
        // В режиме Dr нельзя добавлять слои
        state.newLayer = false;
        ui.newLayer.checked = false;
        ui.newLayerWrap.style.display = 'none';
        ui.clearWrap.style.display = 'flex';
      }
    }, 1200);
  }

  function setStatus(text, isErr = false) {
    if (!ui) return;
    ui.status.textContent = text;
    ui.status.classList.toggle('lt-imp-status--err', Boolean(isErr));
  }

  function updateFileInfo() {
    if (!ui) return;
    if (!state.img) {
      ui.fileInfo.style.display = 'none';
      ui.apply.disabled = true;
      ui.toMini.disabled = true;
      return;
    }
    const iw = state.img.naturalWidth || state.img.width;
    const ih = state.img.naturalHeight || state.img.height;
    ui.fileInfo.style.display = 'block';
    ui.fileInfo.textContent = `${state.fileName} (${iw}×${ih} px)`;
    ui.apply.disabled = false;
    ui.toMini.disabled = false;
  }

  function syncInputsFromState() {
    if (!ui) return;
    ui.x.value = state.x;
    ui.y.value = state.y;
    ui.scale.value = Math.round(state.scale * 100);
    ui.rot.value = state.rotation;
    ui.opacity.value = state.opacity;
    ui.opacityVal.textContent = `${state.opacity}%`;
    ui.flipX.classList.toggle('lt-imp-btn--active', state.flipX);
    ui.flipY.classList.toggle('lt-imp-btn--active', state.flipY);
    ui.fitBtns.forEach((btn) => {
      btn.classList.toggle('lt-imp-btn--active', btn.dataset.fit === state.fitMode);
    });
  }

  function setMiniMode(enable) {
    if (!ui) return;
    const on = Boolean(enable && state.img && !state.instantMode);
    state.miniMode = on;
    ui.minibar.classList.toggle('lt-imp-minibar--open', on);
    if (on) {
      state.isOpen = false;
      ui.panel.classList.remove('lt-imp-panel--open');
      ui.fab.classList.remove('lt-imp-fab--active');
      startPreviewLoop();
    } else if (!state.isOpen && previewCanvas) {
      previewCanvas.style.pointerEvents = 'none';
      previewCanvas.style.touchAction = 'auto';
    }
  }

  function togglePanel(force) {
    if (!ui) return;
    state.isOpen = typeof force === 'boolean' ? force : !state.isOpen;
    if (state.isOpen) setMiniMode(false);
    ui.panel.classList.toggle('lt-imp-panel--open', state.isOpen);
    ui.fab.classList.toggle('lt-imp-fab--active', state.isOpen);
    if (state.isOpen) {
      const app = getApp();
      ui.hookWarn.style.display = app ? 'none' : 'block';
      if (state.img && !state.instantMode) startPreviewLoop();
    } else if (!state.miniMode && previewCanvas) {
      previewCanvas.style.pointerEvents = 'none';
      previewCanvas.style.touchAction = 'auto';
    }
  }

  async function readImageFromClipboardAPI() {
    if (!navigator.clipboard || typeof navigator.clipboard.read !== 'function') {
      setStatus('Ваш браузер не даёт читать буфер кнопкой. Удерживайте палец в поле ниже → «Вставить» или выберите файл.', true);
      return;
    }
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imgType = item.types.find((t) => t.startsWith('image/'));
        if (imgType) {
          const blob = await item.getType(imgType);
          loadImageFromFile(blob);
          return;
        }
      }
      setStatus('В буфере обмена сейчас нет картинки.', true);
    } catch (_) {
      setStatus('Нет доступа к буферу по кнопке. Удерживайте палец в поле ниже → «Вставить».', true);
    }
  }

  function bindUIEvents(containerWork) {
    ui.fab.addEventListener('click', () => togglePanel());
    ui.panel.querySelector('.lt-imp-close').addEventListener('click', () => togglePanel(false));
    ui.toMini.addEventListener('click', () => setMiniMode(true));
    ui.miniExpand.addEventListener('click', () => togglePanel(true));
    ui.miniApply.addEventListener('click', () => {
      if (applyImageToCanvas()) clearPreviewImage(false);
    });
    ui.miniCancel.addEventListener('click', () => clearPreviewImage(true));

    ui.pasteBtn.addEventListener('click', () => readImageFromClipboardAPI());
    ui.pasteBox.addEventListener('input', () => {
      ui.pasteBox.innerHTML = '';
    });

    ui.fileInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) loadImageFromFile(file);
      e.target.value = '';
    });

    // Drag & Drop на зону и на холст
    const handleDropFiles = (e) => {
      const dt = e.dataTransfer;
      if (!dt) return;
      if (dt.files && dt.files.length) {
        const imgFile = [...dt.files].find((f) => f.type.startsWith('image/'));
        if (imgFile) {
          e.preventDefault();
          e.stopPropagation();
          if (!state.isOpen && !state.instantMode) togglePanel(true);
          loadImageFromFile(imgFile);
          return;
        }
      }
      const uri = dt.getData('text/uri-list') || dt.getData('text/plain');
      if (uri && /^https?:\/\//i.test(uri.trim())) {
        e.preventDefault();
        e.stopPropagation();
        if (!state.isOpen && !state.instantMode) togglePanel(true);
        loadImageFromUrl(uri.trim(), 'url-image', false);
      }
    };

    ui.dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      ui.dropzone.classList.add('lt-imp-dropzone--drag');
    });
    ui.dropzone.addEventListener('dragleave', () => {
      ui.dropzone.classList.remove('lt-imp-dropzone--drag');
    });
    ui.dropzone.addEventListener('drop', (e) => {
      ui.dropzone.classList.remove('lt-imp-dropzone--drag');
      handleDropFiles(e);
    });

    containerWork.addEventListener('dragover', (e) => {
      const types = e.dataTransfer ? [...e.dataTransfer.types] : [];
      if (types.includes('Files') || types.includes('text/uri-list')) {
        e.preventDefault();
      }
    });
    containerWork.addEventListener('drop', handleDropFiles);

    // Глобальный Ctrl+V (вставка картинки из буфера обмена)
    document.addEventListener('paste', (e) => {
      const tag = (e.target && e.target.tagName ? e.target.tagName : '').toLowerCase();
      if ((tag === 'input' || tag === 'textarea') && !e.target.closest('.lt-imp-panel')) {
        return;
      }
      const items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (const item of items) {
        if (item.type && item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            if (!state.isOpen && !state.instantMode) togglePanel(true);
            loadImageFromFile(blob);
            return;
          }
        }
      }
    });

    // Кнопки fit-режимов
    ui.fitBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        applyFitMode(btn.dataset.fit, false);
        savePrefs();
        startPreviewLoop();
      });
    });

    // Поля X, Y, Scale, Rotate, Opacity
    ui.x.addEventListener('input', () => {
      state.x = Number(ui.x.value) || 0;
    });
    ui.y.addEventListener('input', () => {
      state.y = Number(ui.y.value) || 0;
    });
    ui.scale.addEventListener('input', () => {
      if (state.fitMode === 'stretch') state.fitMode = 'custom';
      const raw = Number(ui.scale.value);
      if (Number.isFinite(raw) && raw > 0) {
        state.scale = Math.max(0.01, Math.min(20, raw / 100));
      }
      ui.fitBtns.forEach((btn) => btn.classList.remove('lt-imp-btn--active'));
    });
    ui.scale.addEventListener('change', () => {
      const raw = Number(ui.scale.value);
      state.scale = Math.max(0.01, Math.min(20, (Number.isFinite(raw) && raw > 0 ? raw : 100) / 100));
      syncInputsFromState();
    });
    ui.rot.addEventListener('input', () => {
      state.rotation = Number(ui.rot.value) || 0;
    });
    ui.opacity.addEventListener('input', () => {
      state.opacity = Number(ui.opacity.value) || 100;
      ui.opacityVal.textContent = `${state.opacity}%`;
    });

    ui.flipX.addEventListener('click', () => {
      state.flipX = !state.flipX;
      syncInputsFromState();
    });
    ui.flipY.addEventListener('click', () => {
      state.flipY = !state.flipY;
      syncInputsFromState();
    });
    ui.reset.addEventListener('click', () => {
      applyFitMode('contain', true);
      startPreviewLoop();
    });

    // Чекбоксы
    ui.instant.addEventListener('change', () => {
      state.instantMode = ui.instant.checked;
      savePrefs();
      if (state.instantMode && state.img) {
        clearPreviewOverlay();
      } else if (state.img) {
        startPreviewLoop();
      }
    });
    ui.dragCanvas.addEventListener('change', () => {
      state.dragOnCanvas = ui.dragCanvas.checked;
      savePrefs();
    });
    ui.newLayer.addEventListener('change', () => {
      state.newLayer = ui.newLayer.checked;
      ui.clearWrap.style.display = state.newLayer ? 'none' : 'flex';
      savePrefs();
    });
    ui.clear.addEventListener('change', () => {
      state.clearLayer = ui.clear.checked;
    });
    ui.pixel.addEventListener('change', () => {
      state.pixelArt = ui.pixel.checked;
      savePrefs();
    });
    ui.remWhite.addEventListener('change', () => {
      state.removeWhite = ui.remWhite.checked;
      ui.whiteThrWrap.style.display = state.removeWhite ? 'flex' : 'none';
      if (state.img) buildProcessedSource();
    });
    ui.whiteThr.addEventListener('input', () => {
      state.whiteThreshold = Number(ui.whiteThr.value) || 240;
      ui.whiteThrVal.textContent = state.whiteThreshold;
      if (state.img && state.removeWhite) buildProcessedSource();
    });

    // Применить / Очистить
    ui.apply.addEventListener('click', () => {
      if (applyImageToCanvas()) {
        clearPreviewImage(false);
      }
    });
    ui.cancel.addEventListener('click', () => clearPreviewImage(true));

    // Горячие клавиши Alt+I (открыть), Enter (применить), Esc (отмена)
    document.addEventListener('keydown', (e) => {
      if (e.altKey && (e.code === 'KeyI' || e.key.toLowerCase() === 'i' || e.key.toLowerCase() === 'ш')) {
        e.preventDefault();
        togglePanel();
        return;
      }
      if ((!state.isOpen && !state.miniMode) || !state.img) return;
      const tag = (e.target && e.target.tagName ? e.target.tagName : '').toLowerCase();
      if (e.key === 'Enter' && tag !== 'textarea' && !e.target.isContentEditable && !e.target.closest('button')) {
        e.preventDefault();
        if (applyImageToCanvas()) clearPreviewImage(false);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        clearPreviewImage(true);
      }
    });
  }

  function makePanelDraggable(panel, handle) {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let initLeft = 0;
    let initTop = 0;

    handle.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      dragging = true;
      const rect = panel.getBoundingClientRect();
      panel.style.left = rect.left + 'px';
      panel.style.top = rect.top + 'px';
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
      startX = e.clientX;
      startY = e.clientY;
      initLeft = rect.left;
      initTop = rect.top;
      handle.setPointerCapture(e.pointerId);
    });

    handle.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const nextLeft = Math.max(8, Math.min(window.innerWidth - 60, initLeft + (e.clientX - startX)));
      const nextTop = Math.max(8, Math.min(window.innerHeight - 40, initTop + (e.clientY - startY)));
      panel.style.left = nextLeft + 'px';
      panel.style.top = nextTop + 'px';
    });

    const stop = (e) => {
      if (!dragging) return;
      dragging = false;
      try {
        handle.releasePointerCapture(e.pointerId);
      } catch (_) {}
    };
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  }

  waitForCanvasPage();
})();
