import { Text } from "ink"

import { glyphs } from "../glyphs.js"
import { theme } from "../theme.js"

export type PickerItem = {
  key: string
  label: string
  note?: string
}

export type PickerProps = {
  header?: string
  marker?: string
  items: PickerItem[]
  selectedIndex: number
  windowSize: number
  emptyText: string
}

export function Picker({
  header,
  marker,
  items,
  selectedIndex,
  windowSize,
  emptyText,
}: PickerProps) {
  if (items.length === 0) {
    return (
      <>
        <Text dimColor wrap="truncate">
          {emptyText}
        </Text>
        <Text dimColor wrap="truncate">
          Backspace to edit · Esc to clear
        </Text>
      </>
    )
  }

  const size = Math.max(1, windowSize)
  const selected = Math.min(selectedIndex, items.length - 1)
  const start = Math.max(
    0,
    Math.min(selected - Math.floor(size / 2), Math.max(0, items.length - size)),
  )
  const visible = items.slice(start, start + size)

  return (
    <>
      {header ? (
        <Text dimColor wrap="truncate">
          {header}
        </Text>
      ) : null}
      {visible.map((item, offset) => {
        const index = start + offset
        const active = index === selected
        return (
          <Text
            key={item.key}
            color={active ? theme.brand : undefined}
            dimColor={!active}
            wrap="truncate"
          >
            {marker ? `${marker} ` : active ? `${glyphs.pointer} ` : "  "}
            {item.label}
            {item.note ? ` — ${item.note}` : ""}
          </Text>
        )
      })}
    </>
  )
}
