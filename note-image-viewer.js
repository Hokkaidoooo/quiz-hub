(function () {
  "use strict";

  const PADDING = 16;
  const MIN_ZOOM = 0.1;
  const MAX_ZOOM = 4;
  const ZOOM_STEP = 1.25;
  const PAN_STEP = 80;
  let viewer;

  function prepare(container) {
    for (const image of container.querySelectorAll("img")) {
      image.classList.add("note-image-openable");
      image.tabIndex = 0;
      image.setAttribute("role", "button");
      image.setAttribute("aria-haspopup", "dialog");
      image.setAttribute("aria-label", "放大查看：" + (image.alt || "笔记图片"));
      image.title = "点击放大查看";
    }
  }

  function createViewer() {
    const dialog = document.createElement("dialog");
    dialog.id = "quiz-note-image-viewer";
    dialog.className = "note-image-viewer";
    dialog.setAttribute("aria-labelledby", "note-image-viewer-title");
    dialog.innerHTML = `
      <header class="note-image-viewer-toolbar">
        <strong id="note-image-viewer-title">图片预览</strong>
        <div class="note-image-viewer-actions">
          <button type="button" data-action="out" aria-label="缩小图片">−</button>
          <output class="note-image-viewer-zoom" aria-label="图片缩放比例" aria-live="polite"></output>
          <button type="button" data-action="in" aria-label="放大图片">＋</button>
          <button type="button" data-action="fit">适合宽度</button>
          <button type="button" data-action="original">原始大小</button>
          <button type="button" data-action="close" autofocus>关闭</button>
        </div>
        <span class="note-image-viewer-help">拖动或滚动查看 · Ctrl + 滚轮缩放</span>
      </header>
      <p class="note-image-viewer-status" role="status">正在加载图片…</p>
      <div class="note-image-viewer-stage" tabindex="0" aria-label="图片查看区域">
        <div class="note-image-viewer-surface"><img class="note-image-viewer-full" draggable="false" hidden></div>
      </div>`;
    document.body.appendChild(dialog);
    const state = {
      dialog,
      stage: dialog.querySelector(".note-image-viewer-stage"),
      surface: dialog.querySelector(".note-image-viewer-surface"),
      image: dialog.querySelector("img"),
      status: dialog.querySelector("[role=status]"),
      output: dialog.querySelector("output"),
      controls: [...dialog.querySelectorAll("button:not([data-action=close])")],
      ready: false,
      fitted: true,
      scale: 1,
      width: 0,
      height: 0,
      surfaceWidth: 0,
      surfaceHeight: 0,
      trigger: null,
      drag: null,
    };
    dialog.addEventListener("click", handleAction);
    dialog.addEventListener("close", () => {
      state.ready = false;
      state.image.removeAttribute("src");
      state.image.hidden = true;
      endDrag();
      document.documentElement.classList.remove("note-image-viewer-open");
      if (state.trigger?.isConnected) state.trigger.focus({ preventScroll: true });
      state.trigger = null;
    });
    state.image.addEventListener("load", () => {
      if (!dialog.open) return;
      state.ready = true;
      state.image.hidden = false;
      state.status.hidden = true;
      state.controls.forEach(button => { button.disabled = false; });
      fitWidth();
    });
    state.image.addEventListener("error", () => {
      if (!dialog.open) return;
      state.status.textContent = "图片加载失败，请关闭后重试。";
      state.status.hidden = false;
    });
    state.stage.addEventListener("wheel", handleWheel, { passive: false });
    state.stage.addEventListener("pointerdown", startDrag);
    state.stage.addEventListener("pointermove", moveDrag);
    state.stage.addEventListener("pointerup", endDrag);
    state.stage.addEventListener("pointercancel", endDrag);
    state.stage.addEventListener("lostpointercapture", endDrag);
    window.addEventListener("resize", () => {
      if (!state.ready || !dialog.open) return;
      if (state.fitted) fitWidth();
      else setZoom(state.scale);
    });
    return state;
  }

  function fitScale() {
    return Math.min(1, (viewer.stage.clientWidth - PADDING * 2) / viewer.image.naturalWidth);
  }

  function setZoom(scale, anchor, reset = false) {
    if (!viewer.ready) return;
    const { stage, image, surface } = viewer;
    const x = anchor?.x ?? stage.clientWidth / 2;
    const y = anchor?.y ?? stage.clientHeight / 2;
    const imageX = (stage.scrollLeft + x - (viewer.surfaceWidth - viewer.width) / 2) / viewer.scale;
    const imageY = (stage.scrollTop + y - (viewer.surfaceHeight - viewer.height) / 2) / viewer.scale;
    viewer.scale = Math.min(MAX_ZOOM, Math.max(Math.min(MIN_ZOOM, fitScale()), scale));
    viewer.width = image.naturalWidth * viewer.scale;
    viewer.height = image.naturalHeight * viewer.scale;
    viewer.surfaceWidth = Math.max(stage.clientWidth, viewer.width + PADDING * 2);
    viewer.surfaceHeight = Math.max(stage.clientHeight, viewer.height + PADDING * 2);
    image.style.width = viewer.width + "px";
    image.style.height = viewer.height + "px";
    surface.style.width = viewer.surfaceWidth + "px";
    surface.style.height = viewer.surfaceHeight + "px";
    stage.scrollLeft = reset ? 0 : (viewer.surfaceWidth - viewer.width) / 2 + imageX * viewer.scale - x;
    stage.scrollTop = reset ? 0 : (viewer.surfaceHeight - viewer.height) / 2 + imageY * viewer.scale - y;
    viewer.output.value = Math.round(viewer.scale * 100) + "%";
  }

  function fitWidth() {
    viewer.fitted = true;
    setZoom(fitScale(), null, true);
  }

  function zoomBy(factor, anchor) {
    viewer.fitted = false;
    setZoom(viewer.scale * factor, anchor);
  }

  function handleAction(event) {
    const action = event.target.closest("button")?.dataset.action;
    if (action === "close" || event.target === viewer.dialog) viewer.dialog.close();
    else if (action === "in") zoomBy(ZOOM_STEP);
    else if (action === "out") zoomBy(1 / ZOOM_STEP);
    else if (action === "fit") fitWidth();
    else if (action === "original") {
      viewer.fitted = false;
      setZoom(1);
    }
  }

  function open(image) {
    if (!viewer) viewer = createViewer();
    viewer.trigger = image;
    viewer.ready = false;
    viewer.output.value = "";
    viewer.image.hidden = true;
    viewer.image.alt = image.alt || "笔记图片";
    viewer.status.textContent = "正在加载图片…";
    viewer.status.hidden = false;
    viewer.controls.forEach(button => { button.disabled = true; });
    document.documentElement.classList.add("note-image-viewer-open");
    viewer.dialog.showModal();
    viewer.image.src = image.currentSrc || image.src;
  }

  function handleWheel(event) {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    if (!event.deltaY) return;
    const rect = viewer.stage.getBoundingClientRect();
    zoomBy(event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP, { x: event.clientX - rect.left, y: event.clientY - rect.top });
  }

  function startDrag(event) {
    if (!viewer.ready || event.pointerType === "touch" || event.button !== 0) return;
    event.preventDefault();
    viewer.stage.focus({ preventScroll: true });
    viewer.drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: viewer.stage.scrollLeft, top: viewer.stage.scrollTop };
    viewer.stage.setPointerCapture(event.pointerId);
    viewer.stage.classList.add("is-dragging");
  }

  function moveDrag(event) {
    const drag = viewer.drag;
    if (!drag || drag.id !== event.pointerId) return;
    viewer.stage.scrollLeft = drag.left + drag.x - event.clientX;
    viewer.stage.scrollTop = drag.top + drag.y - event.clientY;
  }

  function endDrag() {
    const drag = viewer.drag;
    viewer.drag = null;
    viewer.stage.classList.remove("is-dragging");
    if (drag && viewer.stage.hasPointerCapture(drag.id)) viewer.stage.releasePointerCapture(drag.id);
  }

  document.addEventListener("click", event => {
    const image = event.target.closest?.("img.note-image-openable");
    if (!image) return;
    event.preventDefault();
    open(image);
  });

  document.addEventListener("keydown", event => {
    if (viewer?.dialog.open) {
      // 大图中的按键只操作查看器，避免触发后台作答或切题。
      event.stopImmediatePropagation();
      if (event.key === "Escape") {
        event.preventDefault();
        viewer.dialog.close();
      } else if (!event.ctrlKey && !event.metaKey && !event.altKey) {
        if (["+", "=", "-", "0", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) event.preventDefault();
        if (event.key === "+" || event.key === "=") zoomBy(ZOOM_STEP);
        else if (event.key === "-") zoomBy(1 / ZOOM_STEP);
        else if (event.key === "0") fitWidth();
        else if (event.key.startsWith("Arrow")) {
          viewer.stage.scrollBy({
            left: event.key === "ArrowLeft" ? -PAN_STEP : event.key === "ArrowRight" ? PAN_STEP : 0,
            top: event.key === "ArrowUp" ? -PAN_STEP : event.key === "ArrowDown" ? PAN_STEP : 0,
          });
        }
      }
      return;
    }
    const image = event.target.closest?.("img.note-image-openable");
    if (!image) return;
    if (event.key !== "Enter" && event.key !== " ") {
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    open(image);
  }, true);

  window.QuizNoteImageViewer = Object.freeze({ prepare });
})();
