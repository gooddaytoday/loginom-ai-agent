import { Icon } from "@opencode/ui/icon"

export function AdministratorLock(props: { label: string }) {
  return (
    <span class="flex items-center gap-1 text-12-regular text-v2-text-text-muted">
      <Icon name="lock" size="small" aria-hidden="true" />
      {props.label}
    </span>
  )
}
