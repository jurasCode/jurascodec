import { useShortcutChanges } from '@/lib/hotkeys'
import type { ComponentProps, ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Kbd } from '@/components/ui/kbd'
import { cn } from '@/lib/utils'
import { shortcutOf } from '@/lib/hotkeys'

interface Props extends Omit<ComponentProps<typeof Button>, 'children'> {
  tip: string
  cmd?: string
  active?: boolean
  children: ReactNode
}

/** Маленькая иконка-кнопка с подсказкой и хоткеем. */
export function ToolBtn({ tip, cmd, active, className, children, ...rest }: Props) {
  useShortcutChanges()
  const key = cmd ? shortcutOf(cmd) : ''
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={tip}
          aria-pressed={active}
          className={cn(
            'text-muted-foreground hover:text-foreground',
            active && 'bg-primary/20 text-primary hover:bg-primary/25 hover:text-primary',
            className,
          )}
          {...rest}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="flex items-center gap-2">
        {tip}
        {key && <Kbd>{key}</Kbd>}
      </TooltipContent>
    </Tooltip>
  )
}

export function ToolSep() {
  return <div className="mx-1 h-4 w-px shrink-0 bg-border" />
}
