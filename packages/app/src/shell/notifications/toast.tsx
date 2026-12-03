import { Icon, type IconProps } from "@opencode/ui/icon"
import { Toast, showToast, type ToastOptions } from "@opencode/ui/toast"
import { createContext, createEffect, createSignal, onCleanup, type JSX } from "solid-js"
import { Predicate } from "effect"
import { useLanguage } from "@/runtime/i18n/language"
import { acknowledgeLocalStorageNotice, localStorageNoticePending } from "@/runtime/persistence/storage"

type AppToastOptions = Omit<ToastOptions, "icon"> & {
  icon?: IconProps["name"]
}

export const ToastHeaderContext = createContext<(element: HTMLElement) => void>()

export function createToastHeaderClearance() {
  const headers = new Set<HTMLElement>()
  const [bottom, setBottom] = createSignal(0)
  const measure = () => {
    let edge = 0

    for (const header of headers) {
      if (!header.isConnected) continue
      const bounds = header.getBoundingClientRect()

      if (bounds.height) edge = Math.max(edge, bounds.bottom)
    }

    setBottom(edge)
  }

  const observer = new ResizeObserver(measure)
  window.addEventListener("resize", measure)
  onCleanup(() => {
    window.removeEventListener("resize", measure)
    observer.disconnect()
  })

  return {
    bottom,
    observe(element: HTMLElement) {
      headers.add(element)
      observer.observe(element, { box: "border-box" })
      onCleanup(() => {
        headers.delete(element)
        observer.unobserve(element)
        measure()
      })
    },
  }
}

export function ToastRegion(props: { settingsOpen: boolean; headerBottom: number }) {
  const language = useLanguage()
  const top = () => Math.max(64, props.headerBottom + 8)

  // A write can fail before this region mounts, so the notice waits in storage state until shown once.
  createEffect(() => {
    if (!localStorageNoticePending()) return
    acknowledgeLocalStorageNotice()
    showAppToast({
      variant: "error",
      title: language.t("toast.storage.writeFailed.title"),
      description: language.t("toast.storage.writeFailed.description"),
    })
  })

  return (
    <Toast.Region
      position={language.direction() === "rtl" ? "top-left" : "top-right"}
      offset={{ top: top(), left: 32, right: 32 }}
      mobileOffset={{ top: Math.max(props.settingsOpen ? 96 : 64, top()), left: 16, right: 16 }}
      swipeDirections={["top"]}
    />
  )
}

function showAppToast(options: AppToastOptions | string) {
  if (Predicate.isString(options)) return showToast(options)

  return showToast({
    ...options,
    icon: resolveIcon(options.icon, options.variant),
    actions: options.actions?.map((action) => ({
      ...action,
      variant: action.onClick === "dismiss" ? "secondary" : "primary",
    })),
  })
}

export { showAppToast as showToast }

function resolveIcon(icon: IconProps["name"] | undefined, variant: ToastOptions["variant"]) {
  const name = icon ?? (variant === "success" ? "check" : undefined)

  if (!name) return undefined

  // SAFETY: Solid resolves a function child as a JSX accessor under the toast's render owner, not this imperative
  // call site, so the accessor stands in for the element.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- see SAFETY above
  return (() => <Icon name={name} />) as unknown as JSX.Element
}
