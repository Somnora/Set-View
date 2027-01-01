import { escapeHtml } from '../../escape.ts';
import {
  BUILTIN_PROPS,
  PROP_CATEGORIES,
  filterPropsByCategory,
  searchProps,
  type PropCategory,
  type PropDefinition,
} from '../../props.ts';
import { globalPropStore, type CustomPropAssetMeta } from '../../propStore.ts';
import { formatDims, readUnitSystem } from '../../units.ts';
import { deviceStorage } from '../deviceStorage.ts';
import { createModalShell, wireTabBar } from '../modalShell.ts';
import './styles/props.css';

/** Opens the 3D Set & Prop Asset Library browser and uploader modal. */
export function openPropsLibraryModal(
  onPlaceProp: (assetId: string, customKey?: string) => void,
  customAssets: CustomPropAssetMeta[] = [],
  onUploadCustomAsset?: (file: File) => Promise<void>,
  onDeleteCustomAsset?: (id: string) => Promise<void>,
  // document.body on the 2D page; the dom-overlay root (#overlay) in AR, since
  // only that subtree is displayed inside an immersive session.
  container: HTMLElement = document.body,
): void {
  // The wheel and wrist menus are 3D and stay live while a DOM overlay is up, so
  // this can be selected again with one already open. Two stacked full-screen
  // overlays in a headset leave one behind when the top is closed.
  const shell = createModalShell({ overlayClass: 'props-modal-overlay', dialogClass: 'props-modal-dialog' });
  const { overlay, dialog } = shell;

  const units = readUnitSystem(deviceStorage(), navigator.language);
  let currentCategory: PropCategory | 'all' = 'all';
  let searchQuery = '';

  const getFilteredAssets = () => {
    // Combine built-in props and custom prop definitions
    const customDefs: PropDefinition[] = customAssets.map((a) => ({
      id: a.id,
      name: a.name,
      category: a.category,
      sourceType: 'indexeddb',
      dimensions: a.dimensions,
      defaultColorHex: '#38bdf8',
      description: `Custom 3D model (${a.fileType.toUpperCase()}, ${(a.sizeBytes / 1024).toFixed(1)} KB)`,
      tags: ['custom', a.fileType, a.name.toLowerCase()],
      iconSymbol: '📁',
    }));

    const combined = [...BUILTIN_PROPS, ...customDefs];
    const catFiltered = filterPropsByCategory(combined, currentCategory);
    return searchProps(catFiltered, searchQuery);
  };

  const renderCards = () => {
    const grid = dialog.querySelector<HTMLDivElement>('#props-grid-container');
    if (!grid) return;

    const assets = getFilteredAssets();
    if (assets.length === 0) {
      grid.innerHTML = `
        <div style="grid-column: 1 / -1; text-align: center; padding: 48px; color: #64748b;">
          <div style="font-size: 32px; margin-bottom: 8px;">🔍</div>
          <div style="font-size: 15px; font-weight: 600; color: #94a3b8;">No props found matching your filter</div>
          <div style="font-size: 13px; margin-top: 4px;">Try searching for another keyword or drag-and-drop a .GLB / .OBJ file above</div>
        </div>
      `;
      return;
    }

    grid.innerHTML = assets
      .map((asset) => {
        const catMeta = PROP_CATEGORIES[asset.category] || PROP_CATEGORIES.furniture;
        const isCustom = asset.sourceType === 'indexeddb';
        const { width, height, depth } = asset.dimensions;
        const dimsStr = formatDims(width, height, depth, { system: units, fractionIn: 1 });
        const icon = asset.iconSymbol || catMeta.icon || '📦';

        return `
          <div class="props-card" data-asset-id="${escapeHtml(asset.id)}" data-is-custom="${isCustom}">
            <div class="props-card-header">
              <h3 class="props-card-title">${escapeHtml(icon)} ${escapeHtml(asset.name)}</h3>
              <span class="props-card-badge">${escapeHtml(catMeta.label)}</span>
            </div>
            <div><span class="props-card-dims" title="Width × height × depth">${escapeHtml(dimsStr)}</span></div>
            <p class="props-card-desc">${escapeHtml(asset.description)}</p>
            <div class="props-card-actions">
              <button class="props-btn-place" data-action="place" data-asset-id="${escapeHtml(asset.id)}" data-is-custom="${isCustom}">
                + Place on Set
              </button>
              ${
                isCustom
                  ? `<button class="props-btn-delete" data-action="delete" data-asset-id="${escapeHtml(asset.id)}" title="Delete Custom Model">🗑️</button>`
                  : ''
              }
            </div>
          </div>
        `;
      })
      .join('');

    // Wire up place & delete clicks
    grid.querySelectorAll<HTMLButtonElement>('button[data-action="place"]').forEach((btn) => {
      btn.onclick = () => {
        const id = btn.dataset.assetId!;
        const isCustom = btn.dataset.isCustom === 'true';
        onPlaceProp(id, isCustom ? id : undefined);
        close();
      };
    });

    grid.querySelectorAll<HTMLButtonElement>('button[data-action="delete"]').forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.assetId!;
        if (confirm('Delete this custom 3D model asset from local storage?')) {
          await onDeleteCustomAsset?.(id);
          const idx = customAssets.findIndex((a) => a.id === id);
          if (idx >= 0) customAssets.splice(idx, 1);
          renderCards();
        }
      };
    });
  };

  const close = () => {
    shell.close();
  };
  shell.onRequestClose(close);

  dialog.innerHTML = `
    <div class="props-modal-header">
      <h2>📦 3D Set & Prop Asset Library</h2>
      <button class="collab-modal-close" id="props-close-btn" title="Close">✕</button>
    </div>
    <div class="props-modal-toolbar">
      <input type="text" class="props-search-input" id="props-search-input" placeholder="Search furniture, street and garden, camera grip, flats, lighting..." autofocus />
      <div class="props-tabs">
        <button class="props-tab-btn active" data-category="all">All Assets (${BUILTIN_PROPS.length + customAssets.length})</button>
        <button class="props-tab-btn" data-category="furniture">🪑 Furniture</button>
        <button class="props-tab-btn" data-category="grip_camera">📦 Grip & Camera</button>
        <button class="props-tab-btn" data-category="architecture">🚪 Architecture</button>
        <button class="props-tab-btn" data-category="practical_light">💡 Practical Light</button>
        <button class="props-tab-btn" data-category="outdoor">🌳 Outdoors</button>
        <button class="props-tab-btn" data-category="set_dressing">🎬 Dressing</button>
        <button class="props-tab-btn" data-category="virtual_production">🟩 VFX / Green Screen</button>
        <button class="props-tab-btn" data-category="custom">📁 Custom Uploads (${customAssets.length})</button>
      </div>
    </div>
    <div class="props-modal-body">
      <div class="props-dropzone" id="props-dropzone">
        <input type="file" id="props-file-input" accept=".glb,.gltf,.obj" style="display: none;" />
        <div style="font-size: 24px;">📥</div>
        <div class="props-dropzone-title">Drop .GLB, .GLTF, or .OBJ 3D Model here, or click to browse</div>
        <div class="props-dropzone-sub">Stored locally in high-speed IndexedDB and ready for immediate spatial placement</div>
      </div>
      <div class="props-grid" id="props-grid-container"></div>
    </div>
  `;

  shell.mount(container);

  renderCards();

  // Event handlers
  const closeBtn = dialog.querySelector<HTMLButtonElement>('#props-close-btn');
  if (closeBtn) closeBtn.onclick = close;

  overlay.onclick = (e) => {
    if (e.target === overlay) close();
  };

  const searchInput = dialog.querySelector<HTMLInputElement>('#props-search-input');
  if (searchInput) {
    searchInput.oninput = () => {
      searchQuery = searchInput.value;
      renderCards();
    };
  }

  const tabBtns = dialog.querySelectorAll<HTMLButtonElement>('.props-tab-btn');
  wireTabBar(tabBtns, (btn) => {
    currentCategory = (btn.dataset.category || 'all') as PropCategory | 'all';
    renderCards();
  });

  const dropzone = dialog.querySelector<HTMLDivElement>('#props-dropzone');
  const fileInput = dialog.querySelector<HTMLInputElement>('#props-file-input');

  if (dropzone && fileInput) {
    dropzone.onclick = () => fileInput.click();

    dropzone.ondragover = (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    };

    dropzone.ondragleave = () => {
      dropzone.classList.remove('dragover');
    };

    dropzone.ondrop = async (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      const files = e.dataTransfer?.files;
      if (files && files.length > 0) {
        await handleUpload(files[0]);
      }
    };

    fileInput.onchange = async () => {
      if (fileInput.files && fileInput.files.length > 0) {
        await handleUpload(fileInput.files[0]);
      }
    };
  }

  const handleUpload = async (file: File) => {
    try {
      if (onUploadCustomAsset) {
        await onUploadCustomAsset(file);
        // Refresh custom assets list from store
        const updated = await globalPropStore.listAssetMeta();
        customAssets.length = 0;
        customAssets.push(...updated);
        renderCards();
      }
    } catch (err) {
      alert(`Failed to load 3D model: ${(err as Error).message}`);
    }
  };
}
