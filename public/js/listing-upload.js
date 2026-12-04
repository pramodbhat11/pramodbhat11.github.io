(function () {
    const MAX_IMAGES = 5;
    const MAX_FILE_BYTES = 5 * 1024 * 1024;
    const ALLOWED_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);

    function formatSize(bytes) {
        if (!bytes) return "";
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    }

    function compressImageFile(file) {
        return new Promise((resolve) => {
            if (!file || file.size <= 450 * 1024) {
                return resolve(file);
            }

            const objectUrl = URL.createObjectURL(file);
            const img = new Image();
            img.onload = function () {
                try {
                    const maxDim = 1600;
                    let width = img.naturalWidth || img.width;
                    let height = img.naturalHeight || img.height;

                    if (width <= maxDim && height <= maxDim && file.size <= 1.5 * 1024 * 1024) {
                        URL.revokeObjectURL(objectUrl);
                        return resolve(file);
                    }

                    if (width > maxDim || height > maxDim) {
                        const scale = Math.min(maxDim / width, maxDim / height);
                        width = Math.max(1, Math.round(width * scale));
                        height = Math.max(1, Math.round(height * scale));
                    }

                    const canvas = document.createElement("canvas");
                    canvas.width = width;
                    canvas.height = height;
                    const ctx = canvas.getContext("2d");
                    ctx.drawImage(img, 0, 0, width, height);

                    const targetType = file.type === "image/png" ? "image/png" : (file.type === "image/webp" ? "image/webp" : "image/jpeg");
                    canvas.toBlob(
                        (blob) => {
                            URL.revokeObjectURL(objectUrl);
                            if (blob && blob.size > 0 && blob.size < file.size) {
                                const optimized = new File([blob], file.name, {
                                    type: targetType,
                                    lastModified: Date.now()
                                });
                                return resolve(optimized);
                            }
                            return resolve(file);
                        },
                        targetType,
                        0.82
                    );
                } catch (_) {
                    URL.revokeObjectURL(objectUrl);
                    resolve(file);
                }
            };
            img.onerror = function () {
                URL.revokeObjectURL(objectUrl);
                resolve(file);
            };
            img.src = objectUrl;
        });
    }

    window.initListingUploader = function initListingUploader(config) {
        const form = document.getElementById(config.formId);
        const fileInput = document.getElementById(config.inputId);
        const dropzone = document.getElementById(config.dropzoneId);
        const previewGrid = document.getElementById(config.previewGridId);
        const countEl = document.getElementById(config.countId);
        const errorBox = document.getElementById(config.errorId);
        const progressWrap = document.getElementById(config.progressWrapId);
        const progressFill = document.getElementById(config.progressFillId);
        const progressText = document.getElementById(config.progressTextId);
        const submitBtn = document.getElementById(config.submitBtnId);
        const mode = config.mode || "create";

        if (!form || !fileInput || !previewGrid) return;

        // State items: { kind: 'existing' | 'new', url, name, size, file?, isCover }
        const items = [];
        if (Array.isArray(config.initialImages)) {
            config.initialImages.slice(0, MAX_IMAGES).forEach((img, idx) => {
                if (img && img.url) {
                    items.push({
                        kind: "existing",
                        url: img.url,
                        name: img.name || `Photo ${idx + 1}`,
                        size: img.size || 0,
                        isCover: Boolean(img.isCover)
                    });
                }
            });
            if (items.length > 0 && !items.some((i) => i.isCover)) {
                items[0].isCover = true;
            }
        }

        function showError(msg) {
            if (!errorBox) return;
            if (!msg) {
                errorBox.hidden = true;
                errorBox.textContent = "";
            } else {
                errorBox.hidden = false;
                errorBox.textContent = msg;
            }
        }

        function ensureCover() {
            if (items.length > 0 && !items.some((i) => i.isCover)) {
                items[0].isCover = true;
            }
        }

        function renderPreviews() {
            ensureCover();
            previewGrid.innerHTML = "";
            if (countEl) {
                countEl.textContent = `${items.length} / ${MAX_IMAGES} images selected`;
            }

            items.forEach((item, index) => {
                const card = document.createElement("div");
                card.className = `upload-preview-card ${item.isCover ? "is-cover" : ""}`;

                const imgWrap = document.createElement("div");
                imgWrap.className = "upload-preview-card__img-wrap";

                const img = document.createElement("img");
                img.src = item.url;
                img.alt = item.name || `Image ${index + 1}`;
                imgWrap.appendChild(img);

                if (item.isCover) {
                    const badge = document.createElement("span");
                    badge.className = "upload-cover-badge";
                    badge.textContent = "Cover";
                    imgWrap.appendChild(badge);
                }

                const controls = document.createElement("div");
                controls.className = "upload-preview-card__controls";

                const meta = document.createElement("div");
                meta.className = "upload-preview-card__meta";
                meta.textContent = item.kind === "existing"
                    ? `${item.name} (Saved)`
                    : `${item.name}${item.size ? " · " + formatSize(item.size) : ""}`;
                controls.appendChild(meta);

                const btns = document.createElement("div");
                btns.className = "upload-preview-card__btns";

                const coverBtn = document.createElement("button");
                coverBtn.type = "button";
                coverBtn.className = "mini-ctrl-btn";
                coverBtn.textContent = item.isCover ? "Primary" : "Set Cover";
                coverBtn.disabled = item.isCover;
                coverBtn.addEventListener("click", () => {
                    items.forEach((x, idx) => { x.isCover = idx === index; });
                    renderPreviews();
                });

                const leftBtn = document.createElement("button");
                leftBtn.type = "button";
                leftBtn.className = "mini-ctrl-btn";
                leftBtn.textContent = "←";
                leftBtn.title = "Move left";
                leftBtn.disabled = index === 0;
                leftBtn.addEventListener("click", () => {
                    if (index > 0) {
                        const tmp = items[index - 1];
                        items[index - 1] = items[index];
                        items[index] = tmp;
                        renderPreviews();
                    }
                });

                const rightBtn = document.createElement("button");
                rightBtn.type = "button";
                rightBtn.className = "mini-ctrl-btn";
                rightBtn.textContent = "→";
                rightBtn.title = "Move right";
                rightBtn.disabled = index === items.length - 1;
                rightBtn.addEventListener("click", () => {
                    if (index < items.length - 1) {
                        const tmp = items[index + 1];
                        items[index + 1] = items[index];
                        items[index] = tmp;
                        renderPreviews();
                    }
                });

                const removeBtn = document.createElement("button");
                removeBtn.type = "button";
                removeBtn.className = "mini-ctrl-btn mini-ctrl-btn--danger";
                removeBtn.textContent = "✕";
                removeBtn.title = "Remove image";
                removeBtn.addEventListener("click", () => {
                    if (item.kind === "new" && item.url && item.url.startsWith("blob:")) {
                        URL.revokeObjectURL(item.url);
                    }
                    items.splice(index, 1);
                    showError("");
                    renderPreviews();
                });

                btns.appendChild(coverBtn);
                btns.appendChild(leftBtn);
                btns.appendChild(rightBtn);
                btns.appendChild(removeBtn);
                controls.appendChild(btns);

                card.appendChild(imgWrap);
                card.appendChild(controls);
                previewGrid.appendChild(card);
            });
        }

        async function handleIncomingFiles(fileList) {
            showError("");
            const incoming = Array.from(fileList || []);
            if (incoming.length === 0) return;

            if (items.length + incoming.length > MAX_IMAGES) {
                showError(`Maximum ${MAX_IMAGES} images allowed per listing. You currently have ${items.length}.`);
                fileInput.value = "";
                return;
            }

            for (const rawFile of incoming) {
                if (!ALLOWED_TYPES.has(String(rawFile.type || "").toLowerCase())) {
                    showError(`"${rawFile.name}" is not a supported format. Please choose JPG, JPEG, PNG, or WEBP images.`);
                    continue;
                }
                if (rawFile.size > 15 * 1024 * 1024) {
                    showError(`"${rawFile.name}" is too large (${formatSize(rawFile.size)}). Please choose images under 5 MB.`);
                    continue;
                }

                const optimized = await compressImageFile(rawFile);
                if (optimized.size > MAX_FILE_BYTES) {
                    showError(`"${rawFile.name}" still exceeds the 5 MB limit after optimization.`);
                    continue;
                }

                items.push({
                    kind: "new",
                    file: optimized,
                    url: URL.createObjectURL(optimized),
                    name: optimized.name || rawFile.name,
                    size: optimized.size,
                    isCover: items.length === 0
                });
            }

            fileInput.value = "";
            renderPreviews();
        }

        fileInput.addEventListener("change", () => {
            handleIncomingFiles(fileInput.files);
        });

        if (dropzone) {
            ["dragenter", "dragover"].forEach((ev) => {
                dropzone.addEventListener(ev, (e) => {
                    e.preventDefault();
                    dropzone.classList.add("is-dragover");
                });
            });
            ["dragleave", "drop"].forEach((ev) => {
                dropzone.addEventListener(ev, (e) => {
                    e.preventDefault();
                    dropzone.classList.remove("is-dragover");
                });
            });
            dropzone.addEventListener("drop", (e) => {
                if (e.dataTransfer && e.dataTransfer.files) {
                    handleIncomingFiles(e.dataTransfer.files);
                }
            });
        }

        let isUploading = false;
        form.addEventListener("submit", (e) => {
            e.preventDefault();
            if (isUploading) return;

            showError("");
            if (items.length === 0) {
                showError("Please upload at least 1 image (up to 5 allowed).");
                return;
            }
            if (items.length > MAX_IMAGES) {
                showError(`Maximum ${MAX_IMAGES} images allowed.`);
                return;
            }

            const formData = new FormData();
            const elements = Array.from(form.elements);
            for (const el of elements) {
                if (!el.name || el.type === "file" || el.disabled) continue;
                if ((el.type === "checkbox" || el.type === "radio") && !el.checked) continue;
                formData.append(el.name, el.value);
            }

            if (mode === "edit") {
                let newFileIndex = 0;
                const manifest = items.map((item) => {
                    if (item.kind === "existing") {
                        return { kind: "existing", url: item.url, isCover: Boolean(item.isCover) };
                    }
                    formData.append("images", item.file, item.name || `image_${newFileIndex}.jpg`);
                    const entry = { kind: "new", fileIndex: newFileIndex, isCover: Boolean(item.isCover) };
                    newFileIndex += 1;
                    return entry;
                });
                formData.append("imageManifest", JSON.stringify(manifest));
            } else {
                const coverIdx = Math.max(0, items.findIndex((i) => i.isCover));
                formData.append("coverIndex", String(coverIdx));
                items.forEach((item, idx) => {
                    if (item.file) {
                        formData.append("images", item.file, item.name || `image_${idx}.jpg`);
                    }
                });
            }

            isUploading = true;
            const originalText = submitBtn ? submitBtn.textContent : "";
            if (submitBtn) {
                submitBtn.disabled = true;
                submitBtn.textContent = mode === "edit" ? "Updating..." : "Uploading & Publishing...";
            }
            if (progressWrap) progressWrap.hidden = false;
            if (progressFill) progressFill.style.width = "0%";
            if (progressText) progressText.textContent = "Uploading images... 0%";

            const xhr = new XMLHttpRequest();
            xhr.open("POST", form.action, true);
            xhr.setRequestHeader("X-Requested-With", "XMLHttpRequest");
            xhr.setRequestHeader("Accept", "application/json");

            xhr.upload.onprogress = function (evt) {
                if (evt.lengthComputable) {
                    const pct = Math.min(99, Math.round((evt.loaded / evt.total) * 100));
                    if (progressFill) progressFill.style.width = `${pct}%`;
                    if (progressText) {
                        progressText.textContent = pct < 99
                            ? `Uploading images... ${pct}%`
                            : "Processing on cloud storage...";
                    }
                }
            };

            xhr.onload = function () {
                let payload = null;
                try {
                    payload = JSON.parse(xhr.responseText || "{}");
                } catch (_) {
                    payload = null;
                }

                if (xhr.status >= 200 && xhr.status < 300 && payload && payload.success) {
                    if (progressFill) progressFill.style.width = "100%";
                    if (progressText) progressText.textContent = "Completed! Redirecting...";
                    window.location.href = payload.redirectUrl || "/farmers/my-listings";
                    return;
                }

                isUploading = false;
                if (submitBtn) {
                    submitBtn.disabled = false;
                    submitBtn.textContent = originalText;
                }
                if (progressWrap) progressWrap.hidden = true;
                showError((payload && payload.error) || "Upload failed. Please verify your images and try again.");
            };

            xhr.onerror = function () {
                isUploading = false;
                if (submitBtn) {
                    submitBtn.disabled = false;
                    submitBtn.textContent = originalText;
                }
                if (progressWrap) progressWrap.hidden = true;
                showError("Network error during upload. Please check your connection and try again.");
            };

            xhr.send(formData);
        });

        renderPreviews();
    };
})();
