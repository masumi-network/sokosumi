import * as React from "react"
import { Slot as SlotPrimitive } from "radix-ui"
import { cva, type VariantProps } from "class-variance-authority"

import { ButtonLoadingBar } from "@/components/ui/button-loading-bar"
import { cn } from "@/lib/utils"

const buttonVariants = cva(
  "inline-flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-[color,background-color,border-color,transform] duration-150 ease-out press disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-hidden border border-transparent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:ring-2 aria-invalid:ring-destructive aria-invalid:ring-offset-2 aria-invalid:ring-offset-background",
  {
    variants: {
      variant: {
        primary: "bg-primary text-primary-foreground hover:bg-primary-hover",
        // The guide's default is the bordered button: one filled primary per
        // view, and Neutral 950 fill belongs to the X alone.
        default: "border-border bg-background text-foreground hover:bg-accent",
        // No private focus ring. Every variant wears the one shared ring, so
        // the most dangerous button is not the one with the faintest focus
        // mark. Its own ring measured 1.41:1 in light and 1.70:1 in dark,
        // against 7.04 and 5.07 for the shared one.
        //
        // The fill is the guide's X, Neutral 950 (Neutral 50 in dark). It is
        // not the bordered default: the solid X is what marks danger; the
        // confirmation copy still names the irreversible step.
        destructive:
          "bg-semantic-destructive-solid text-semantic-destructive-foreground hover:bg-destructive-hover",
        outline:
          "border-control-border hover:bg-accent hover:text-accent-foreground bg-background",
        secondary: "bg-quinary text-foreground hover:bg-quaternary",
        ghost: "hover:bg-accent hover:text-accent-foreground",
        link: "text-foreground underline underline-offset-4",
        muted: "text-muted-foreground hover:bg-transparent hover:text-muted-foreground",
      },
      size: {
        default: "h-10 px-4 py-2 has-[>svg]:px-3",
        sm: "h-8 rounded-md gap-1.5 px-3 has-[>svg]:px-2.5",
        lg: "h-10 rounded-md px-6 has-[>svg]:px-4",
        icon: "size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function preventActivation(event: React.MouseEvent<HTMLButtonElement>) {
  // Also cancels the implicit form submission that Enter in a field fires
  // through the submit button, and keeps the click from reaching a clickable
  // parent such as a row.
  event.preventDefault()
  event.stopPropagation()
}

function Button({
  className,
  variant,
  size,
  asChild = false,
  loading = false,
  disabled,
  onClick,
  onClickCapture,
  children,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
    /**
     * A request this button started is running. A bar sweeps along the bottom
     * edge while the label and icon stay as they are, so the button never
     * changes size and its name still says what is busy. It stays focusable
     * (`aria-disabled`, not `disabled`, so it keeps full contrast) and ignores
     * clicks, Enter and form submission until `loading` is false again.
     * Screen readers hear "<label>, in progress" once, through the polite
     * region `ButtonLoadingAnnouncer` mounts at the root.
     */
    loading?: boolean
  }) {
  const Comp = asChild ? SlotPrimitive.Slot : "button"
  return (
    <Comp
      data-slot="button"
      {...props}
      className={cn(
        buttonVariants({ variant, size }),
        loading && "relative cursor-progress overflow-hidden",
        className
      )}
      // Loading wins over disabled: a native `disabled` would drop focus and
      // fade the bar, and the two must never be set together.
      disabled={loading ? undefined : disabled}
      aria-busy={loading || props["aria-busy"] || undefined}
      aria-disabled={loading || props["aria-disabled"]}
      onClickCapture={loading ? preventActivation : onClickCapture}
      onClick={loading ? preventActivation : onClick}
    >
      <SlotPrimitive.Slottable>{children}</SlotPrimitive.Slottable>
      {loading && <ButtonLoadingBar />}
    </Comp>
  )
}

export { Button, buttonVariants }
