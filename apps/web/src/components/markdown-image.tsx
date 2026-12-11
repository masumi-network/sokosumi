import type { ComponentPropsWithoutRef } from "react";
import { useRememberedImageSize } from "@/hooks/use-remembered-image-size";

/**
 * Sized from its last load, so a row that scrolls back into a virtualized
 * list does not grow by the image a frame after it mounts.
 */
export function MarkdownImage({
  src,
  alt,
  ...props
}: Omit<ComponentPropsWithoutRef<"img">, "src"> & {
  src?: Blob | string;
}) {
  const size = useRememberedImageSize(
    typeof src === "string" ? src : undefined,
  );
  return (
    <img
      src={typeof src === "string" ? src : undefined}
      alt={alt}
      className="h-auto max-w-full rounded-lg"
      {...props}
      {...size}
    />
  );
}
