import { TriangleAlert } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import type { SaveAnswer } from '@/lib/dirty'
import { useEditor } from '@/store/editor'

/** «Сохранить изменения в проекте?» — перед закрытием программы, новым проектом, открытием другого. */
export function SavePromptDialog() {
  const prompt = useEditor((s) => s.savePrompt)
  const name = useEditor((s) => s.project.name)
  const answer = (a: SaveAnswer) => {
    prompt?.resolve(a)
    useEditor.setState({ savePrompt: null })
  }
  return (
    <Dialog open={!!prompt} onOpenChange={(v) => !v && answer('cancel')}>
      <DialogContent className="sm:max-w-sm" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <TriangleAlert className="size-5 text-amber-400" /> Сохранить изменения?
          </DialogTitle>
          <DialogDescription>
            В проекте «{name || 'Без названия'}» есть несохранённые изменения. Если {prompt?.action ?? 'продолжить'} без
            сохранения, они будут потеряны.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:justify-between">
          <Button variant="ghost" className="text-destructive" onClick={() => answer('discard')}>
            Не сохранять
          </Button>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => answer('cancel')}>
              Отмена
            </Button>
            <Button autoFocus onClick={() => answer('save')}>
              Сохранить
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
