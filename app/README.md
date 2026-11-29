# JurasCodec — интерфейс

React 19 + shadcn/ui + Zustand + Vite. Описание проекта и план — в [../README.md](../README.md) и [../Docs/ROADMAP.md](../Docs/ROADMAP.md).

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # проверка типов + сборка
```

Структура `src/`:

- `components/` — зоны рабочего пространства (`AppMenuBar`, `MainToolbar`, `DockPanel`, `PreviewPanel`, `MasterBus`, `timeline/`), `ui/` — компоненты shadcn
- `store/` — модель проекта и все операции монтажа с undo/redo
- `engine/` — импорт медиа (миниатюры, пики) и движок предпросмотра
- `lib/` — таймкод (drop-frame), реестр команд и хоткеев, фейды, файл проекта
