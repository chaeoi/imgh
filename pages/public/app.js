import { MAX_IMAGES, MAX_UPLOAD_BYTES } from "./upload-limits.js";

const TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const form = document.querySelector("#upload-form");
const fileInput = document.querySelector("#file");
const picker = document.querySelector("#picker");
const choose = document.querySelector("#choose");
const selection = document.querySelector("#selection");
const selectionCount = document.querySelector("#selection-count");
const selectionSize = document.querySelector("#selection-size");
const previews = document.querySelector("#previews");
const compressionDialog = document.querySelector("#compression-dialog");
const compressionSize = document.querySelector("#compression-size");
const submit = document.querySelector("#submit");
const add = document.querySelector("#add");
const result = document.querySelector("#result");
const links = document.querySelector("#links");
const copyLinks = document.querySelector("#copy-links");
const copyMarkdown = document.querySelector("#copy-markdown");
const manualCopy = document.querySelector("#manual-copy");
const expiry = document.querySelector("#expiry");
const status = document.querySelector("#status");

const selected = [];
let uploading = false;

form.hidden = false;
for (const button of [choose, add, document.querySelector("#choose-another")]) {
  button.addEventListener("click", () => fileInput.click());
}
fileInput.addEventListener("change", () => {
  addFiles(Array.from(fileInput.files));
  fileInput.value = "";
});

form.addEventListener("dragover", (event) => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = uploading ? "none" : "copy";
  form.toggleAttribute("data-dragging", !uploading);
});

form.addEventListener("dragleave", (event) => {
  if (!form.contains(event.relatedTarget)) form.removeAttribute("data-dragging");
});

form.addEventListener("drop", (event) => {
  event.preventDefault();
  form.removeAttribute("data-dragging");
  addFiles(Array.from(event.dataTransfer.files));
});

document.addEventListener("paste", (event) => {
  const images = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith("image/"));
  if (!images.length) return;
  event.preventDefault();
  addFiles(images);
});

function addFiles(files) {
  if (!files.length || uploading || compressionDialog.open) return;
  if (selected.length + files.length > MAX_IMAGES) {
    setStatus("每批最多选择 10 张图片。");
    return;
  }
  if (files.some((file) => file.type && !TYPES.has(file.type))) {
    setStatus("请选择 JPG、PNG、GIF 或 WebP 图片。");
    return;
  }

  for (const file of files) {
    selected.push({ file, url: URL.createObjectURL(file) });
  }
  result.hidden = true;
  manualCopy.hidden = true;
  showSelection();
  submit.focus({ preventScroll: true });
}

function showSelection() {
  picker.hidden = selected.length > 0;
  selection.hidden = selected.length === 0;
  const size = totalSize();
  selectionCount.textContent = `已选 ${selected.length} 张图片`;
  selectionSize.textContent = formatBytes(size);
  previews.replaceChildren(...selected.map(({ file, url }, index) => {
    const card = document.createElement("li");
    card.className = "thumbnail";
    const image = new Image();
    image.alt = "";
    image.src = url;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `移除 ${file.name}`);
    remove.addEventListener("click", () => {
      URL.revokeObjectURL(url);
      selected.splice(index, 1);
      showSelection();
      const next = previews.querySelectorAll(".remove")[index] ?? (selected.length ? add : choose);
      next.focus({ preventScroll: true });
    });
    const name = document.createElement("span");
    name.className = "filename";
    name.textContent = file.name;
    name.title = file.name;
    card.append(image, remove, name);
    return card;
  }));
  setStatus(size > MAX_UPLOAD_BYTES ? "图片合计超过 5 MiB，可压缩后上传。" : "");
}

function totalSize() {
  return selected.reduce((sum, { file }) => sum + file.size, 0);
}

function formatBytes(size) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MiB`;
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!selected.length || uploading) return;

  if (totalSize() > MAX_UPLOAD_BYTES) {
    compressionSize.textContent = `所选图片合计 ${formatBytes(totalSize())}，超出 5 MiB。`;
    compressionDialog.returnValue = "";
    compressionDialog.showModal();
    return;
  }
  void upload(false);
});

compressionDialog.addEventListener("close", () => {
  if (compressionDialog.returnValue === "compress") void upload(true);
});

async function upload(shouldCompress) {
  if (!selected.length || uploading) return;
  setUploading(true);
  const originals = selected.map(({ file }) => file);

  let files = originals;
  if (shouldCompress) {
    setStatus("正在压缩图片…", true);
    try {
      files = await compressBatch(originals);
    } catch {
      setUploading(false);
      setStatus("无法将这批图片压缩到 5 MiB 内，请减少图片后重试。");
      submit.focus({ preventScroll: true });
      return;
    }
  }

  setStatus("正在上传图片…", true);
  try {
    const body = new FormData();
    for (const file of files) body.append("images", file, "image");

    const response = await fetch("/api/images", { method: "POST", body });
    const data = await response.json().catch(() => null);
    if (!response.ok || data?.paths?.length !== originals.length) {
      setStatus(data?.error ?? "上传失败，请稍后重试。");
      return;
    }

    showResults(data, originals);
  } catch {
    setStatus("上传失败，请检查网络后重试。");
  } finally {
    setUploading(false);
    if (!selection.hidden) submit.focus({ preventScroll: true });
  }
}

function setUploading(active) {
  uploading = active;
  submit.disabled = add.disabled = active;
  for (const button of previews.querySelectorAll(".remove")) button.disabled = active;
}

async function compressBatch(files) {
  const ordered = files.map((file, index) => ({ file, index }))
    .sort((first, second) => first.file.size - second.file.size);
  const compressed = [];
  let remaining = MAX_UPLOAD_BYTES;
  for (const [position, { file, index }] of ordered.entries()) {
    const limit = Math.floor(remaining / (files.length - position));
    const image = file.size <= limit ? file : await compress(file, limit);
    compressed[index] = image;
    remaining -= image.size;
  }
  return compressed;
}
async function compress(source, limit) {
  const image = await createImageBitmap(source);
  const canvas = document.createElement("canvas");
  try {
    const context = canvas.getContext("2d");
    let scale = Math.min(1, 4096 / Math.max(image.width, image.height));
    for (let attempt = 0; attempt < 7; attempt++) {
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.9, 0.78, 0.65]) {
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", quality));
        if (blob && blob.size <= limit) return blob;
      }
      scale *= 0.72;
    }
    throw new Error("Image could not fit the upload size limit");
  } finally {
    image.close();
    canvas.width = canvas.height = 0;
  }
}

function showResults({ paths, expiresAt }, files) {
  const urls = paths.map((path) => new URL(path, location.origin).href);
  links.replaceChildren(...urls.map((url, index) => {
    const row = document.createElement("li");
    row.className = "link-row";

    const name = document.createElement("label");
    name.className = "filename";
    name.htmlFor = `link-${index}`;
    name.textContent = files[index].name;
    name.title = files[index].name;

    const field = document.createElement("input");
    field.className = "link-field";
    field.id = name.htmlFor;
    field.type = "url";
    field.readOnly = true;
    field.value = url;

    const button = document.createElement("button");
    button.className = "button secondary";
    button.type = "button";
    button.textContent = "复制";
    button.setAttribute("aria-label", `复制 ${files[index].name} 的链接`);
    button.addEventListener("click", () => copy(url, "链接"));
    row.append(name, field, button);
    return row;
  }));

  const time = new Date(expiresAt);
  expiry.dateTime = time.toISOString();
  expiry.textContent = time.toLocaleTimeString("zh-CN", { hour12: false });
  copyLinks.hidden = urls.length === 1;
  copyLinks.onclick = () => copy(urls.join("\n"), "全部链接");
  copyMarkdown.onclick = () => copy(urls.map((url) => `![图片](${url})`).join("\n"), " Markdown");
  for (const { url } of selected) URL.revokeObjectURL(url);
  selected.length = 0;
  previews.replaceChildren();
  selection.hidden = true;
  result.hidden = false;
  setStatus("");
  (copyLinks.hidden ? links.querySelector("button") : copyLinks).focus({ preventScroll: true });
}

async function copy(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    manualCopy.hidden = true;
    setStatus(`已复制${label}。`, true);
  } catch {
    manualCopy.hidden = false;
    manualCopy.value = text;
    manualCopy.focus();
    manualCopy.select();
    setStatus("请手动复制已选中的内容。");
  }
}

function setStatus(message, success = false) {
  status.toggleAttribute("data-success", success);
  status.textContent = message;
}
