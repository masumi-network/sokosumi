"use client"

import * as React from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useUiMessages } from "@/components/ui/use-ui-messages"
import { cn } from "@/lib/utils"

interface ColorPickerProps {
  value?: string
  onChange?: (color: string) => void
  onBlur?: () => void
  disabled?: boolean
  className?: string
  label?: string
  placeholder?: string
  /** Heading above the preset swatches. */
  presetsLabel?: string
  /** Forwarded to the trigger so a `FormLabel` can name it. */
  id?: string
  "aria-describedby"?: string
  "aria-invalid"?: boolean
}

const ColorPicker = React.forwardRef<HTMLInputElement, ColorPickerProps>(
  (
    {
      value = "#000000",
      onChange,
      onBlur,
      disabled,
      className,
      label,
      placeholder,
      presetsLabel,
      id,
      "aria-describedby": ariaDescribedBy,
      "aria-invalid": ariaInvalid,
    },
    ref,
  ) => {
    const t = useUiMessages()
    const colorInputId = React.useId()
    const resolvedPlaceholder = placeholder ?? t("colorPlaceholder")
    const resolvedPresetsLabel = presetsLabel ?? t("presetColors")
    const [internalValue, setInternalValue] = React.useState(value)
    const [isOpen, setIsOpen] = React.useState(false)

    // Sync internal value with prop value
    React.useEffect(() => {
      setInternalValue(value)
    }, [value])

    const handleColorChange = (newColor: string) => {
      setInternalValue(newColor)
      onChange?.(newColor)
    }

    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      const newColor = e.target.value
      handleColorChange(newColor)
    }

    const handleColorInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      const newColor = e.target.value
      handleColorChange(newColor)
    }

    // Predefined color palette
    const presetColors = [
      "#000000",
      "#ffffff",
      "#ef4444",
      "#f97316",
      "#eab308",
      "#22c55e",
      "#06b6d4",
      "#3b82f6",
      "#8b5cf6",
      "#ec4899",
      "#6b7280",
      "#f3f4f6",
    ]

    return (
      <div className={cn("space-y-2", className)}>
        {label && (
          <Label htmlFor={id ?? colorInputId} className="text-sm font-medium">
            {label}
          </Label>
        )}
        <Popover open={isOpen} onOpenChange={setIsOpen}>
          <PopoverTrigger asChild>
            <Button
              id={id}
              aria-describedby={ariaDescribedBy}
              aria-invalid={ariaInvalid}
              variant="outline"
              disabled={disabled}
              className={cn("w-full justify-start text-left font-normal", !internalValue && "text-muted-foreground")}
            >
              <div className="mr-2 size-4 rounded border border-border" style={{ backgroundColor: internalValue }} />
              {internalValue || resolvedPlaceholder}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-64 p-3" align="start">
            <div className="space-y-3">
              {/* Color input */}
              <div className="flex items-center space-x-2">
                <input
                  ref={ref}
                  id={colorInputId}
                  type="color"
                  aria-label={t("colorPickerInput")}
                  // A native color input cannot hold "", so an unset color shows black.
                  value={internalValue || "#000000"}
                  onChange={handleColorInputChange}
                  onBlur={onBlur}
                  disabled={disabled}
                  className="h-8 w-16 rounded border border-border bg-transparent cursor-pointer disabled:cursor-not-allowed"
                />
                <Input
                  value={internalValue}
                  onChange={handleInputChange}
                  onBlur={onBlur}
                  disabled={disabled}
                  placeholder="#000000"
                  aria-label={t("colorHexInput")}
                  className="flex-1 font-mono"
                />
              </div>

              {/* Preset colors */}
              <div>
                <Label className="text-xs font-medium text-muted-foreground mb-2 block">{resolvedPresetsLabel}</Label>
                <div className="grid grid-cols-6 gap-2">
                  {presetColors.map((color) => (
                    <button
                      key={color}
                      type="button"
                      onClick={() => handleColorChange(color)}
                      disabled={disabled}
                      className={cn(
                        "size-8 rounded border-2 transition-[border-color,opacity] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50",
                        internalValue === color
                          ? "border-ring ring-2 ring-ring ring-offset-2 ring-offset-background"
                          : "border-border hover:border-ring",
                      )}
                      style={{ backgroundColor: color }}
                      aria-label={t("selectColor", { color })}
                    />
                  ))}
                </div>
              </div>
            </div>
          </PopoverContent>
        </Popover>
      </div>
    )
  },
)

ColorPicker.displayName = "ColorPicker"

export { ColorPicker }
