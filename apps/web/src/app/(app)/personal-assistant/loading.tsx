import { PageHeaderSkeleton } from "@/components/list-page-skeleton";
import { SokosumiLoader } from "@/components/ui/sokosumi-loader";

export default function SokoBotLoading() {
  return (
    <div className="w-full">
      <PageHeaderSkeleton action />
      <div className="flex min-h-[60dvh] w-full items-center justify-center">
        <SokosumiLoader size={40} />
      </div>
    </div>
  );
}
