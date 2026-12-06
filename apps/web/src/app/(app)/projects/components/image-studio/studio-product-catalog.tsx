import type {
  StudioProduct,
  StudioProductCatalog,
  StudioProductPhoto,
} from "@sokosumi/core-client";
import {
  isValidHttpUrl,
  MAX_STUDIO_BATCH_IMAGES as MAX_BATCH,
  normalizeWebsiteUrl,
} from "@sokosumi/utils";
import { Package, Plus, Table2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAbortController } from "@/hooks/effects/use-abort-controller";
import {
  attachStudioCatalogPhoto,
  getStudioProducts,
  importStudioProducts,
  saveStudioProducts,
} from "@/lib/actions/image-studio/product-catalog";

import type { StudioBatchProduct } from "./studio-batch";
import { StudioProductPhotoControl } from "./studio-product-photo";
import {
  StudioProductTableImport,
  type StudioTableImport,
} from "./studio-product-table-import";
import {
  STUDIO_TOOLBAR_LABEL_CLASS,
  StudioToolbarTip,
} from "./studio-project-toolbar";

const MAX_PRODUCTS = 20;

export function StudioProductCatalogDialog({
  disabled,
  projectId,
  websiteUrl,
  websiteProducts,
  onWebsiteProductsReviewed,
  onUseProduct,
  onUseBatch,
  canUseProduct = true,
}: {
  disabled?: boolean;
  projectId: string;
  websiteUrl?: string | null;
  websiteProducts?: StudioProduct[] | null;
  onWebsiteProductsReviewed?: () => void;
  onUseProduct: (
    product: StudioProduct,
    photo: StudioProductPhoto | null,
  ) => void;
  onUseBatch?: (products: StudioBatchProduct[]) => void;
  canUseProduct?: boolean;
}) {
  const t = useTranslations("App.Studio.ProductCatalog");
  const [open, setOpen] = useState(false);
  const usedProduct = useRef(false);
  const [catalog, setCatalog] = useState<StudioProductCatalog | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [website, setWebsite] = useState(websiteUrl ?? "");
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState("");
  const [saveFailed, setSaveFailed] = useState(false);
  const [transitionPending, startTransition] = useTransition();
  const batchPreparation = useAbortController();
  const [preparingBatch, setPreparingBatch] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const pending = transitionPending || preparingBatch || uploadingPhoto;
  const [batchCopies, setBatchCopies] = useState<Record<string, number>>({});
  const [recentImportIds, setRecentImportIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [includePhotos, setIncludePhotos] = useState(true);
  const [fromTable, setFromTable] = useState(false);
  const products = catalog?.products ?? [];
  const selected = products.find(({ id }) => id === selectedId) ?? products[0];
  const full = products.length >= MAX_PRODUCTS;
  const batchSelection = products.flatMap((product) =>
    batchCopies[product.id]
      ? [{ product, copies: batchCopies[product.id] }]
      : [],
  );
  const batchCount = batchSelection.reduce(
    (sum, entry) => sum + entry.copies,
    0,
  );
  const importedBatchCandidates = products
    .filter(
      ({ id, name }) =>
        recentImportIds.has(id) && !batchCopies[id] && name.trim(),
    )
    .slice(0, Math.max(0, MAX_BATCH - batchCount));
  const canApplyBatch =
    canUseProduct &&
    batchCount > 0 &&
    batchCount <= MAX_BATCH &&
    batchSelection.every(
      ({ product }) =>
        product.name.trim() &&
        (!includePhotos ||
          !product.imageUrl ||
          isValidHttpUrl(product.imageUrl)),
    );

  function handleLoad() {
    startTransition(async () => {
      setMessage("");
      try {
        const saved = await getStudioProducts({ projectId });
        setCatalog(saved);
        setSaveFailed(false);
        setDirty(false);
        if (websiteProducts) {
          applyImportedProducts(websiteProducts, saved);
          onWebsiteProductsReviewed?.();
        }
      } catch {
        setMessage(t("loadError"));
      }
    });
  }

  function handleOpenChange(nextOpen: boolean) {
    if (transitionPending || uploadingPhoto || disabled) return;
    if (!nextOpen) {
      batchPreparation.abort();
      setPreparingBatch(false);
    }
    setOpen(nextOpen);
    if (!nextOpen) return;
    if (!dirty) {
      handleLoad();
    } else if (websiteProducts && catalog) {
      applyImportedProducts(websiteProducts, catalog);
      onWebsiteProductsReviewed?.();
    }
  }

  function setProducts(next: StudioProduct[]) {
    setCatalog((current) => current && { ...current, products: next });
    setDirty(true);
  }

  function handleAdd() {
    if (full || pending) return;
    const id = crypto.randomUUID();
    setProducts([
      ...products,
      { id, name: "", description: "", price: "", url: null, imageUrl: null },
    ]);
    setSelectedId(id);
  }

  function handleChange(update: Partial<StudioProduct>) {
    if (!selected) return;
    setProducts(
      products.map((product) =>
        product.id === selected.id ? { ...product, ...update } : product,
      ),
    );
  }

  function applyImportedProducts(
    incoming: StudioProduct[],
    base: StudioProductCatalog,
  ): number {
    if (!incoming.length) {
      setMessage(t("noImportResults"));
      return 0;
    }
    const keys = new Set(
      base.products.map(({ url, name }) => JSON.stringify([url, name])),
    );
    const additions = incoming
      .filter((product) => {
        const key = JSON.stringify([product.url, product.name]);
        if (keys.has(key)) return false;
        keys.add(key);
        return true;
      })
      .slice(0, MAX_PRODUCTS - base.products.length);
    const first = additions[0];
    if (!first) {
      setMessage(
        t(
          base.products.length >= MAX_PRODUCTS
            ? "catalogFull"
            : "alreadyImported",
        ),
      );
      return 0;
    }
    setCatalog({ ...base, products: [...base.products, ...additions] });
    setRecentImportIds(new Set(additions.map(({ id }) => id)));
    setDirty(true);
    setSelectedId(first.id);
    setMessage(t("imported", { count: additions.length }));
    return additions.length;
  }

  function handleTableImport(result: StudioTableImport) {
    if (!catalog || pending) return;
    const added = applyImportedProducts(result.products, catalog);
    const notAdded = result.products.length - added;
    setMessage(
      [
        t("tableAdded", { count: added, table: result.table }),
        result.withoutName
          ? t("tableWithoutName", { count: result.withoutName })
          : "",
        notAdded
          ? t("tableNotAdded", { count: notAdded, limit: MAX_PRODUCTS })
          : "",
        result.droppedLinks
          ? t("tableLinksDropped", { count: result.droppedLinks })
          : "",
      ]
        .filter(Boolean)
        .join(" "),
    );
    if (!added) return;
    setFromTable(false);
    // The focused Add button unmounts; land on the first added product.
    requestAnimationFrame(() =>
      document.getElementById("studio-product-name")?.focus(),
    );
  }

  function handleImport() {
    const url = normalizeWebsiteUrl(website);
    if (!url || !catalog || full || pending) return;
    startTransition(async () => {
      setMessage("");
      try {
        const result = await importStudioProducts({ projectId, url });
        applyImportedProducts(result.products, catalog);
      } catch {
        setMessage(t("importError"));
      }
    });
  }

  function handleSave() {
    if (!catalog || pending) return;
    startTransition(async () => {
      setMessage("");
      try {
        setCatalog(await saveStudioProducts({ projectId, catalog }));
        setSaveFailed(false);
        setDirty(false);
        setMessage(t("saved"));
      } catch {
        setSaveFailed(true);
        setMessage(t("saveError"));
      }
    });
  }

  function handleUse(product: StudioProduct, withPhoto: boolean) {
    if (pending || !canUseProduct || !product.name.trim()) return;
    function use(photo: StudioProductPhoto | null) {
      usedProduct.current = true;
      setOpen(false);
      onUseProduct(product, photo);
    }

    if (!withPhoto || product.photo || !product.imageUrl) {
      use(withPhoto ? (product.photo ?? null) : null);
      return;
    }

    const imageUrl = product.imageUrl;
    startTransition(async () => {
      setMessage("");
      try {
        use(
          await attachStudioCatalogPhoto({
            projectId,
            name: product.name,
            imageUrl,
          }),
        );
      } catch {
        setMessage(t("attachPhotoError"));
      }
    });
  }

  async function handleUseBatch() {
    if (pending || !canApplyBatch || !onUseBatch) return;
    const preparation = batchPreparation.start();
    setPreparingBatch(true);
    setMessage("");
    try {
      const entries: StudioBatchProduct[] = [];
      for (const { product, copies } of batchSelection) {
        let photo = includePhotos ? (product.photo ?? null) : null;
        if (includePhotos && !photo && product.imageUrl) {
          try {
            photo = await attachStudioCatalogPhoto({
              projectId,
              name: product.name,
              imageUrl: product.imageUrl,
            });
          } catch {
            if (!preparation.signal.aborted) {
              setMessage(t("batchPhotoError", { name: product.name }));
            }
            return;
          }
          if (preparation.signal.aborted) return;
        }
        entries.push({ product, copies, photo });
      }
      usedProduct.current = true;
      setOpen(false);
      onUseBatch(entries);
    } finally {
      batchPreparation.release(preparation);
      if (!preparation.signal.aborted) {
        setPreparingBatch(false);
      }
    }
  }

  const triggerLabel = t(websiteProducts ? "reviewImportedProducts" : "title");

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <StudioToolbarTip label={triggerLabel}>
        <DialogTrigger asChild disabled={disabled}>
          <Button disabled={disabled} size="sm" type="button" variant="outline">
            <Package aria-hidden />
            <span className={STUDIO_TOOLBAR_LABEL_CLASS}>{triggerLabel}</span>
          </Button>
        </DialogTrigger>
      </StudioToolbarTip>
      <DialogContent
        className="app-scrollbar max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          if (!usedProduct.current) return;
          usedProduct.current = false;
          event.preventDefault();
        }}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>
            {t("description", { count: MAX_PRODUCTS })}
          </DialogDescription>
        </DialogHeader>
        {catalog ? (
          <div className="min-w-0 space-y-4">
            <fieldset className="min-w-0 space-y-3" disabled={pending}>
              <div className="space-y-1.5">
                <Label htmlFor="studio-catalog-website">{t("website")}</Label>
                <Input
                  id="studio-catalog-website"
                  inputMode="url"
                  onChange={(event) => setWebsite(event.currentTarget.value)}
                  placeholder={t("websitePlaceholder")}
                  value={website}
                />
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={full || !normalizeWebsiteUrl(website)}
                    onClick={handleImport}
                    size="sm"
                    type="button"
                    variant="secondary"
                  >
                    {t("import")}
                  </Button>
                  <Button
                    aria-expanded={fromTable}
                    disabled={full}
                    onClick={() => setFromTable((open) => !open)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    <Table2 aria-hidden />
                    {t("fromTable")}
                  </Button>
                </div>
              </div>
              {fromTable && !full ? (
                <StudioProductTableImport
                  disabled={pending}
                  onImport={handleTableImport}
                  room={MAX_PRODUCTS - products.length}
                />
              ) : null}
              {onUseBatch && importedBatchCandidates.length ? (
                <Button
                  onClick={() =>
                    setBatchCopies((current) => ({
                      ...current,
                      ...Object.fromEntries(
                        importedBatchCandidates.map(({ id }) => [id, 1]),
                      ),
                    }))
                  }
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <Plus aria-hidden />
                  {t("addImportedToBatch", {
                    count: importedBatchCandidates.length,
                  })}
                </Button>
              ) : null}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-muted-foreground text-xs">
                  {t("count", { count: products.length, limit: MAX_PRODUCTS })}
                </p>
                <Button
                  disabled={full}
                  onClick={handleAdd}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <Plus aria-hidden />
                  {t("add")}
                </Button>
              </div>
              {selected ? (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="studio-catalog-product">
                      {t("product")}
                    </Label>
                    <select
                      className="border-input bg-background text-foreground focus-visible:ring-ring h-9 w-full rounded-md border px-3 text-sm focus-visible:ring-2"
                      id="studio-catalog-product"
                      onChange={(event) =>
                        setSelectedId(event.currentTarget.value)
                      }
                      value={selected.id}
                    >
                      {products.map(({ id, name }) => (
                        <option key={id} value={id}>
                          {name.trim() || t("untitled")}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="studio-product-name">{t("name")}</Label>
                    <Input
                      id="studio-product-name"
                      maxLength={160}
                      value={selected.name}
                      onChange={(event) =>
                        handleChange({ name: event.currentTarget.value })
                      }
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="studio-product-description">
                      {t("productDescription")}
                    </Label>
                    <Textarea
                      id="studio-product-description"
                      maxLength={800}
                      value={selected.description}
                      onChange={(event) =>
                        handleChange({ description: event.currentTarget.value })
                      }
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="studio-product-price">{t("price")}</Label>
                    <Input
                      id="studio-product-price"
                      maxLength={80}
                      value={selected.price}
                      onChange={(event) =>
                        handleChange({ price: event.currentTarget.value })
                      }
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="studio-product-page">
                      {t("productUrl")}
                    </Label>
                    <Input
                      id="studio-product-page"
                      inputMode="url"
                      maxLength={2048}
                      value={selected.url ?? ""}
                      onChange={(event) =>
                        handleChange({ url: event.currentTarget.value || null })
                      }
                    />
                  </div>
                  <div className="space-y-1.5">
                    <StudioProductPhotoControl
                      onPhotoChange={(photo) =>
                        handleChange(
                          photo
                            ? { photo, imageUrl: null }
                            : { photo: undefined },
                        )
                      }
                      onUploadingChange={setUploadingPhoto}
                      photo={selected.photo ?? null}
                      uploading={uploadingPhoto}
                    />
                    {!selected.photo ? (
                      <>
                        <Label htmlFor="studio-product-image">
                          {t("imageUrl")}
                        </Label>
                        <Input
                          id="studio-product-image"
                          inputMode="url"
                          maxLength={2048}
                          value={selected.imageUrl ?? ""}
                          onChange={(event) =>
                            handleChange({
                              imageUrl: event.currentTarget.value || null,
                            })
                          }
                        />
                      </>
                    ) : null}
                    {!selected.photo &&
                    selected.imageUrl &&
                    isValidHttpUrl(selected.imageUrl) ? (
                      <a
                        className="text-foreground text-xs underline underline-offset-2"
                        href={selected.imageUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {t("viewPhoto")}
                      </a>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      disabled={
                        !canUseProduct ||
                        !selected.name.trim() ||
                        Boolean(
                          selected.imageUrl &&
                            !isValidHttpUrl(selected.imageUrl),
                        )
                      }
                      onClick={() => handleUse(selected, true)}
                      size="sm"
                      type="button"
                      variant="secondary"
                    >
                      {t("use")}
                    </Button>
                    {selected.photo || selected.imageUrl ? (
                      <Button
                        disabled={!canUseProduct || !selected.name.trim()}
                        onClick={() => handleUse(selected, false)}
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        {t("useDetailsOnly")}
                      </Button>
                    ) : null}
                    {onUseBatch && !batchCopies[selected.id] ? (
                      <Button
                        disabled={
                          !selected.name.trim() || batchCount >= MAX_BATCH
                        }
                        onClick={() =>
                          setBatchCopies((current) => ({
                            ...current,
                            [selected.id]: 1,
                          }))
                        }
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        {t("addToBatch")}
                      </Button>
                    ) : null}
                    <Button
                      onClick={() =>
                        setProducts(
                          products.filter(({ id }) => id !== selected.id),
                        )
                      }
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      {t("remove")}
                    </Button>
                  </div>
                </>
              ) : null}
              {onUseBatch && batchSelection.length ? (
                <section
                  className="border-border space-y-3 rounded-lg border p-3"
                  aria-label={t("batchTitle")}
                >
                  <h3 className="text-sm font-medium">{t("batchTitle")}</h3>
                  <ul className="space-y-2">
                    {batchSelection.map(({ product, copies }) => (
                      <li
                        key={product.id}
                        className="flex flex-wrap items-center gap-2"
                      >
                        <span className="min-w-0 flex-1 text-sm break-words">
                          {product.name || t("untitled")}
                        </span>
                        <select
                          aria-label={t("copiesFor", { name: product.name })}
                          className="border-input bg-background text-foreground focus-visible:ring-ring h-9 rounded-md border px-2 text-sm focus-visible:ring-2"
                          onChange={(event) => {
                            const count = Number(event.currentTarget.value);
                            setBatchCopies((current) => ({
                              ...current,
                              [product.id]: count,
                            }));
                          }}
                          value={copies}
                        >
                          {Array.from(
                            { length: MAX_BATCH - batchCount + copies },
                            (_, index) => (
                              <option key={index + 1} value={index + 1}>
                                {index + 1}×
                              </option>
                            ),
                          )}
                        </select>
                        <Button
                          aria-label={t("removeFromBatch", {
                            name: product.name,
                          })}
                          onClick={() =>
                            setBatchCopies((current) => ({
                              ...current,
                              [product.id]: 0,
                            }))
                          }
                          size="sm"
                          type="button"
                          variant="ghost"
                        >
                          {t("removeBatchItem")}
                        </Button>
                      </li>
                    ))}
                  </ul>
                  {batchSelection.some(
                    ({ product }) => product.photo || product.imageUrl,
                  ) ? (
                    <label className="flex items-center gap-2 text-xs">
                      <input
                        checked={includePhotos}
                        onChange={(event) =>
                          setIncludePhotos(event.currentTarget.checked)
                        }
                        type="checkbox"
                      />
                      {t("includePhotos")}
                    </label>
                  ) : null}
                  <p className="text-muted-foreground text-xs">
                    {t("batchNote")}
                  </p>
                  <Button
                    disabled={!canApplyBatch}
                    onClick={handleUseBatch}
                    size="sm"
                    type="button"
                    variant="secondary"
                  >
                    {t("useBatch")}
                  </Button>
                </section>
              ) : null}
            </fieldset>
          </div>
        ) : pending ? (
          <p className="text-muted-foreground text-sm" role="status">
            {t("loading")}
          </p>
        ) : (
          <Button
            onClick={handleLoad}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("retry")}
          </Button>
        )}
        {catalog && pending ? (
          <p className="text-muted-foreground text-sm" role="status">
            {t("working")}
          </p>
        ) : null}
        {message ? (
          <p className="text-muted-foreground text-sm" role="status">
            {message}
          </p>
        ) : null}
        {saveFailed ? (
          <Button
            disabled={pending}
            onClick={handleLoad}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("discardAndReload")}
          </Button>
        ) : null}
        <DialogFooter>
          <Button
            disabled={transitionPending || uploadingPhoto}
            onClick={() => handleOpenChange(false)}
            type="button"
            variant="outline"
          >
            {t("close")}
          </Button>
          {catalog ? (
            <Button
              disabled={
                !dirty ||
                products.some(
                  ({ name, imageUrl, url }) =>
                    !name.trim() ||
                    (imageUrl && !isValidHttpUrl(imageUrl)) ||
                    (url && !isValidHttpUrl(url)),
                )
              }
              loading={pending}
              onClick={handleSave}
              type="button"
            >
              {t("save")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
