import Image, { type ImageProps } from "next/image";
import type { ComponentType, SVGProps } from "react";

import { cn } from "@/lib/utils";

interface LogoProps extends Omit<ImageProps, "src" | "alt"> {
  variant?: "black" | "white";
}

interface IconProps extends SVGProps<SVGSVGElement> {
  size?: number;
  animated?: boolean;
}

interface ThemedLogoProps extends Omit<LogoProps, "variant" | "className"> {
  LogoComponent: ComponentType<LogoProps>;
}

function ThemedLogo({ LogoComponent, ...props }: ThemedLogoProps) {
  return (
    <>
      <LogoComponent variant="black" className="dark:hidden" {...props} />
      <LogoComponent variant="white" className="hidden dark:block" {...props} />
    </>
  );
}

function SokosumiLogo({ variant = "black", ...props }: LogoProps) {
  return (
    <Image
      src={`/images/logos/sokosumi-logo-${variant}.svg`}
      alt="Sokosumi Logo"
      width={200}
      height={26}
      {...props}
    />
  );
}

function SokosumiIcon({
  className,
  size = 32,
  animated = true,
  ...props
}: IconProps) {
  // Inline SVG for SokosumiIconFlat (black/white by variant, using currentColor for adaptability)
  return (
    <svg
      viewBox="0 0 950 950"
      fill="none"
      width={size}
      height={size}
      aria-label="Sokosumi"
      className={cn(
        animated &&
          "motion-safe:animate-fade-in motion-safe:animate-rotate-once",
        className,
      )}
      {...props}
    >
      <path
        d="M475 0C737.335 0 950 212.665 950 475C950 737.335 737.335 950 475 950C212.665 950 0 737.335 0 475C0 212.665 212.665 0 475 0ZM153 475.721C153 613.086 265.71 724.483 404.701 724.483C543.692 724.483 656.402 613.125 656.402 475.721H586.485C586.485 574.783 504.96 655.361 404.701 655.361C304.442 655.361 222.917 574.745 222.917 475.721H153ZM545.732 225C406.742 225 294.031 337.236 294.031 475.722H363.948C363.948 375.879 445.474 294.666 545.732 294.666C645.991 294.666 727.516 375.918 727.517 475.722H797.434C797.433 337.274 684.723 225 545.732 225Z"
        fill="currentColor"
      />
    </svg>
  );
}

function MasumiMessengerIcon({
  className,
  size,
  animated: _animated = true,
  ...props
}: IconProps) {
  return (
    <svg
      viewBox="0 0 253 245"
      fill="none"
      width={size}
      height={size}
      className={cn(className)}
      {...props}
    >
      <path
        d="M130.01 0C62.38 0 7.55 54.82 7.55 122.46C7.55 135.96 9.73 148.96 13.78 161.13C16.93 170.6 17.05 181.52 15.53 191.53C14 201.62 10.98 209.77 8.79 213.5L0 228.49L17.29 226.97C30.44 225.82 51.28 221.46 72.48 230.59C89.64 239.74 109.23 244.93 130.01 244.93C197.65 244.93 252.48 190.1 252.48 122.46C252.48 54.82 197.65 0 130.01 0ZM111.38 188.3C74.85 188.3 45.22 158.93 45.22 122.71H63.61C63.61 148.83 85.04 170.08 111.39 170.08C137.74 170.08 159.17 148.83 159.17 122.71H177.54C177.54 158.94 147.92 188.3 111.38 188.3ZM195.93 122.71C195.93 96.59 174.5 75.33 148.15 75.33C121.8 75.33 100.38 96.58 100.38 122.71H82C82 86.48 111.62 57.11 148.16 57.11C184.69 57.12 214.31 86.49 214.31 122.71H195.93Z"
        fill="currentColor"
      />
    </svg>
  );
}

export { MasumiMessengerIcon, SokosumiIcon, SokosumiLogo, ThemedLogo };
