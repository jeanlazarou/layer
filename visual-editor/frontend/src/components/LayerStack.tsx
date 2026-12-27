import React, { useRef, useState } from 'react'
import {
  Box,
  Card,
  CardContent,
  Typography,
  IconButton,
  Divider,
  Button,
  Tooltip,
  InputBase,
} from '@mui/material'
import VisibilityIcon from '@mui/icons-material/Visibility'
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff'
import LockIcon from '@mui/icons-material/Lock'
import LockOpenIcon from '@mui/icons-material/LockOpen'
import DragIndicatorIcon from '@mui/icons-material/DragIndicator'
import AddIcon from '@mui/icons-material/Add'
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline'
import { DragDropContext, Droppable, Draggable, DropResult, DraggableProvidedDragHandleProps } from '@hello-pangea/dnd'
import AddLayerDialog from './AddLayerDialog'
import type { ConditionState, Layer, LayerId } from '../types'
import { isBuiltinLayer, isLayerPure } from '../types'

// ── PurityBadge ────────────────────────────────────────────────────────────────

function PurityBadge({ layer, onToggle }: { layer: Layer; onToggle: () => void }) {
  const pure = isLayerPure(layer)
  const builtin = isBuiltinLayer(layer.name)
  const title = builtin
    ? `Built-in layer: always ${pure ? 'pure' : 'impure'}`
    : pure
      ? 'Pure: cannot call effects (log, data I/O, …). Click to mark @layer<impure>.'
      : 'Impure: may perform effects. Click to make it pure.'
  return (
    <Tooltip title={title}>
      <Box
        component="span"
        onClick={(e: React.MouseEvent) => {
          e.stopPropagation()
          if (!builtin) onToggle()
        }}
        sx={{
          fontSize: '0.6rem',
          px: 0.6,
          py: 0.1,
          borderRadius: 1,
          border: '1px solid',
          borderColor: pure ? '#2e7d32' : '#e65100',
          color: pure ? '#2e7d32' : '#e65100',
          cursor: builtin ? 'default' : 'pointer',
          fontWeight: 600,
          userSelect: 'none',
        }}
      >
        {pure ? 'pure' : 'impure'}
      </Box>
    </Tooltip>
  )
}

// ── Diff utilities ─────────────────────────────────────────────────────────────

function extractFunctionNames(code: string): Set<string> {
  const names = new Set<string>()
  const re = /\bfn\s+(\w+)\s*\(/g
  let m: RegExpExecArray | null
  while ((m = re.exec(code)) !== null) {
    names.add(m[1])
  }
  return names
}

interface DiffResult {
  added: string[]      // present in this layer, absent in layer below
  wrapped: string[]    // present in both; this layer calls through to the lower one
  overridden: string[] // present in both; this layer does not call through
}

function computeLayerDiff(selected: Layer, layerBelow: Layer): DiffResult {
  const selectedFns = extractFunctionNames(selected.code)
  const belowFns    = extractFunctionNames(layerBelow.code)

  const added: string[]      = []
  const wrapped: string[]    = []
  const overridden: string[] = []

  selectedFns.forEach(fn => {
    if (!belowFns.has(fn)) {
      added.push(fn)
    } else {
      // Wrap detection: the body references <lowerLayer>.<fn>
      const callsThrough = new RegExp(`\\b${layerBelow.name}\\.${fn}\\b`).test(selected.code)
      if (callsThrough) {
        wrapped.push(fn)
      } else {
        overridden.push(fn)
      }
    }
  })

  return { added, wrapped, overridden }
}

// ── DiffPills ──────────────────────────────────────────────────────────────────

const PILL_STYLES = {
  added:      { bg: '#2e7d32', fg: '#fff' }, // green
  wrapped:    { bg: '#0277bd', fg: '#fff' }, // blue
  overridden: { bg: '#e65100', fg: '#fff' }, // amber-orange
} as const

type PillKind = keyof typeof PILL_STYLES

function DiffPill({ name, kind }: { name: string; kind: PillKind }) {
  const { bg, fg } = PILL_STYLES[kind]
  return (
    <Box
      component="span"
      sx={{
        fontSize: '0.58rem',
        px: 0.6,
        py: 0.15,
        bgcolor: bg,
        color: fg,
        borderRadius: 0.5,
        fontFamily: 'monospace',
        lineHeight: 1.4,
      }}
    >
      {name}
    </Box>
  )
}

function DiffSection({ diff, layerBelowName }: { diff: DiffResult; layerBelowName: string }) {
  const hasAny = diff.added.length > 0 || diff.wrapped.length > 0 || diff.overridden.length > 0
  if (!hasAny) return null

  return (
    <Box sx={{ mt: 0.75, pt: 0.5, borderTop: '1px solid', borderColor: 'divider' }}>
      <Typography variant="caption" sx={{ fontSize: '0.6rem', color: 'text.disabled', display: 'block', mb: 0.4 }}>
        vs {layerBelowName}
      </Typography>

      {diff.added.length > 0 && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.4, mb: 0.3 }}>
          {diff.added.map(fn => <DiffPill key={fn} name={fn} kind="added" />)}
        </Box>
      )}
      {diff.wrapped.length > 0 && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.4, mb: 0.3 }}>
          {diff.wrapped.map(fn => <DiffPill key={fn} name={fn} kind="wrapped" />)}
        </Box>
      )}
      {diff.overridden.length > 0 && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.4 }}>
          {diff.overridden.map(fn => <DiffPill key={fn} name={fn} kind="overridden" />)}
        </Box>
      )}
    </Box>
  )
}

// ── Conditions ─────────────────────────────────────────────────────────────────

const mono = '"JetBrains Mono", ui-monospace, Menlo, monospace'

/** Editing a layer's condition: Enter or leaving applies (empty removes it), Escape cancels. */
function ConditionField({ layerName, initial, onDone }: { layerName: string; initial: string; onDone: (text: string | null) => void }) {
  const done = useRef(false)
  const finish = (text: string | null) => {
    if (done.current) return
    done.current = true
    onDone(text)
  }
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 0.5 }} onClick={e => e.stopPropagation()}>
      <Box component="span" sx={{ fontFamily: mono, fontSize: '0.72rem', color: '#7b1fa2', fontWeight: 600 }}>
        if
      </Box>
      <InputBase
        autoFocus
        defaultValue={initial}
        placeholder="weight >= 10"
        inputProps={{ 'aria-label': `Condition of ${layerName}`, spellCheck: false }}
        onKeyDown={e => {
          e.stopPropagation()
          if (e.key === 'Enter') finish((e.target as HTMLInputElement).value)
          if (e.key === 'Escape') finish(null)
        }}
        onBlur={e => finish(e.target.value)}
        sx={{ flex: 1, fontFamily: mono, fontSize: '0.72rem', px: 0.5, border: '1px solid', borderColor: 'primary.main', borderRadius: 0.5, '& input': { p: '1px 0' } }}
      />
    </Box>
  )
}

// ── LayerCard ──────────────────────────────────────────────────────────────────

interface LayerCardProps {
  layer: Layer
  isSelected: boolean
  errorCount: number
  diff?: DiffResult
  layerBelowName?: string
  onSelect: () => void
  onToggle: (layerId: string) => void
  /** Hovering (or focusing) the eye previews the toggle; null stops. */
  onTogglePreview: (layerId: string | null) => void
  /** The program is being previewed with this layer toggled. */
  previewing: boolean
  /** Whether the layer's condition held, when it has one and is enabled. */
  conditionState?: ConditionState
  /** Set the layer's condition (undefined removes it). */
  onConditionChange: (layerId: string, condition: string | undefined) => void
  onLockToggle: (layerId: string) => void
  onPurityToggle: (layerId: string) => void
  onDelete: (layerId: string) => void
  isDragging?: boolean
  dragHandleProps?: DraggableProvidedDragHandleProps | null
}

const LayerCard: React.FC<LayerCardProps> = ({
  layer,
  isSelected,
  errorCount,
  diff,
  layerBelowName,
  onSelect,
  onToggle,
  onTogglePreview,
  previewing,
  conditionState,
  onConditionChange,
  onLockToggle,
  onPurityToggle,
  onDelete,
  isDragging = false,
  dragHandleProps
}) => {
  // After a click the pointer is still on the eye: don't preview toggling back.
  const clicked = useRef(false)
  const [editingCondition, setEditingCondition] = useState(false)
  const condition = layer.enabled && layer.condition ? conditionState : undefined
  const conditionOff = !!condition && !condition.active
  const status = !layer.enabled
    ? 'Hidden'
    : !condition
      ? 'Active'
      : condition.error
        ? 'Off: the condition fails'
        : condition.active
          ? 'Active: the condition holds'
          : 'Off: the condition is false'
  return (
    <Card
      elevation={isDragging ? 12 : isSelected ? 4 : 1}
      sx={{
        mb: 0.75,
        cursor: 'pointer',
        opacity: layer.enabled ? (conditionOff ? 0.65 : 1) : 0.5,
        border: isSelected ? 1.5 : 0,
        borderColor: 'primary.main',
        transition: 'all 0.2s',
        bgcolor: isDragging ? 'action.hover' : 'background.paper',
        transform: isDragging ? 'rotate(2deg)' : 'none',
        '&:hover': {
          elevation: 3,
          transform: isDragging ? 'rotate(2deg)' : 'translateY(-1px)',
        },
      }}
      onClick={onSelect}
    >
      <CardContent sx={{ p: 1.25, '&:last-child': { pb: 1.25 } }}>
        <Box sx={{ display: 'flex', alignItems: 'center', mb: 0.5 }}>
          <div
            {...dragHandleProps}
            onClick={(e) => e.stopPropagation()}
            style={{
              display: 'flex',
              alignItems: 'center',
              cursor: layer.locked ? 'not-allowed' : (isDragging ? 'grabbing' : 'grab'),
              marginRight: '6px',
            }}
          >
            <DragIndicatorIcon
              sx={{
                color: layer.locked ? 'action.disabled' : 'text.disabled',
                fontSize: 18,
                pointerEvents: 'none',
              }}
            />
          </div>
          <Box
            sx={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              bgcolor: layer.color,
              mr: 0.75,
              flexShrink: 0, // long names (wrap_factorial) must not squash it
            }}
          />
          <Typography variant="body2" sx={{ flexGrow: 1, fontWeight: 600, fontSize: '0.875rem' }}>
            {layer.name}
          </Typography>

          {!isBuiltinLayer(layer.name) && (
            <IconButton
              size="small"
              onClick={(e) => {
                e.stopPropagation()
                onDelete(layer.id)
              }}
              title="Delete layer"
              sx={{ p: 0.5 }}
            >
              <DeleteOutlineIcon sx={{ fontSize: 16 }} />
            </IconButton>
          )}

          <IconButton
            size="small"
            onClick={(e) => {
              e.stopPropagation()
              if (layer.id !== 'core') onLockToggle(layer.id)
            }}
            disabled={layer.id === 'core'}
            title={layer.id === 'core' ? 'Core layer cannot be unlocked' : layer.locked ? 'Unlock layer' : 'Lock layer'}
            sx={{ p: 0.5 }}
          >
            {layer.locked ? (
              <LockIcon sx={{ fontSize: 16 }} />
            ) : (
              <LockOpenIcon sx={{ fontSize: 16 }} />
            )}
          </IconButton>

          <IconButton
            size="small"
            onClick={(e) => {
              e.stopPropagation()
              if (layer.locked) return
              clicked.current = true
              onTogglePreview(null)
              onToggle(layer.id)
            }}
            onMouseEnter={() => !layer.locked && onTogglePreview(layer.id)}
            onMouseLeave={() => {
              clicked.current = false
              onTogglePreview(null)
            }}
            onFocus={() => !layer.locked && !clicked.current && onTogglePreview(layer.id)}
            onBlur={() => onTogglePreview(null)}
            disabled={layer.locked}
            title={layer.locked ? 'Locked layers cannot be toggled' : layer.enabled ? 'Disable layer' : 'Enable layer'}
            sx={{ p: 0.5 }}
          >
            {layer.enabled ? (
              <VisibilityIcon sx={{ fontSize: 16 }} />
            ) : (
              <VisibilityOffIcon sx={{ fontSize: 16 }} />
            )}
          </IconButton>
        </Box>

        {editingCondition ? (
          <ConditionField
            layerName={layer.name}
            initial={layer.condition ?? ''}
            onDone={text => {
              setEditingCondition(false)
              if (text !== null && text.trim() !== (layer.condition ?? '')) onConditionChange(layer.id, text.trim() || undefined)
            }}
          />
        ) : layer.condition && layer.name !== 'core' ? (
          <Tooltip title={condition?.error ?? `if ${layer.condition}: active only while it holds. Click to edit (empty removes it).`}>
            <Box
              component="button"
              aria-label={`Edit the condition of ${layer.name}`}
              onClick={(e: React.MouseEvent) => {
                e.stopPropagation()
                setEditingCondition(true)
              }}
              sx={{
                display: 'block',
                width: '100%',
                textAlign: 'left',
                font: 'inherit',
                fontFamily: mono,
                fontSize: '0.72rem',
                mb: 0.5,
                px: 0.5,
                py: 0.1,
                border: '1px dashed',
                borderColor: condition?.error ? 'error.main' : 'divider',
                borderRadius: 0.5,
                bgcolor: 'transparent',
                color: 'text.primary',
                cursor: 'text',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              <Box component="span" sx={{ color: '#7b1fa2', fontWeight: 600 }}>
                if
              </Box>{' '}
              {layer.condition}
            </Box>
          </Tooltip>
        ) : (
          isSelected &&
          layer.name !== 'core' && (
            <Box
              component="button"
              aria-label={`Add a condition to ${layer.name}`}
              title="Make the layer active only while a condition on variables holds (like -D on the command line)"
              onClick={(e: React.MouseEvent) => {
                e.stopPropagation()
                setEditingCondition(true)
              }}
              sx={{ display: 'block', font: 'inherit', fontSize: '0.65rem', mb: 0.4, p: 0, border: 0, bgcolor: 'transparent', color: 'text.disabled', cursor: 'pointer', '&:hover': { color: 'primary.main' } }}
            >
              + condition
            </Box>
          )
        )}

        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
          <PurityBadge layer={layer} onToggle={() => onPurityToggle(layer.id)} />
          <Typography variant="caption" color={conditionOff ? 'warning.dark' : 'text.secondary'} sx={{ fontSize: '0.7rem', flexGrow: 1 }}>
            {status}
            {previewing && (
              <Box component="span" sx={{ color: 'info.main', ml: 0.5 }}>
                → {layer.enabled ? 'hidden' : 'active'} (preview)
              </Box>
            )}
            {layer.locked && ' • Locked'}
          </Typography>
          {errorCount > 0 && (
            <Tooltip title={`${errorCount} error${errorCount > 1 ? 's' : ''} in this layer`}>
              <Box component="span" sx={{ fontSize: '0.65rem', fontWeight: 700, color: 'error.main' }}>
                ● {errorCount}
              </Box>
            </Tooltip>
          )}
        </Box>

        {isSelected && diff && layerBelowName && (
          <DiffSection diff={diff} layerBelowName={layerBelowName} />
        )}
      </CardContent>
    </Card>
  )
}

// ── DiffLegend ─────────────────────────────────────────────────────────────────

function DiffLegend() {
  const entries: { kind: PillKind; label: string }[] = [
    { kind: 'added',      label: 'adds' },
    { kind: 'wrapped',    label: 'wraps' },
    { kind: 'overridden', label: 'overrides' },
  ]
  return (
    <Box sx={{ display: 'flex', gap: 0.75, alignItems: 'center', mt: 0.75 }}>
      {entries.map(({ kind, label }) => (
        <Box key={kind} sx={{ display: 'flex', alignItems: 'center', gap: 0.35 }}>
          <Box sx={{ width: 7, height: 7, borderRadius: '50%', bgcolor: PILL_STYLES[kind].bg }} />
          <Typography variant="caption" sx={{ fontSize: '0.6rem', color: 'text.disabled' }}>
            {label}
          </Typography>
        </Box>
      ))}
    </Box>
  )
}

// ── LayerStack ─────────────────────────────────────────────────────────────────

interface LayerStackProps {
  layers: Layer[]
  /** The comments at the top of the file, shown as a card when there are some. */
  header: string
  selectedLayerId: LayerId
  errorCounts: Record<string, number>
  onLayerSelect: (layerId: LayerId) => void
  onLayerToggle: (layerId: string) => void
  /** Hovering a layer's eye previews the toggle (null: stop). */
  onTogglePreview: (layerId: string | null) => void
  /** The layer whose toggle is being previewed. */
  previewLayerId: string | null
  /** Whether each conditional layer's condition held, by layer name. */
  conditionStates: Record<string, ConditionState>
  onConditionChange: (layerId: string, condition: string | undefined) => void
  onLockToggle: (layerId: string) => void
  onPurityToggle: (layerId: string) => void
  onDeleteLayer: (layerId: string) => void
  onLayerReorder: (layers: Layer[]) => void
  onAddLayer: (layer: Omit<Layer, 'id'>) => void
}

const LayerStack: React.FC<LayerStackProps> = ({
  layers,
  header,
  selectedLayerId,
  errorCounts,
  onLayerSelect,
  onLayerToggle,
  onTogglePreview,
  previewLayerId,
  conditionStates,
  onConditionChange,
  onLockToggle,
  onPurityToggle,
  onDeleteLayer,
  onLayerReorder,
  onAddLayer,
}) => {
  const [addDialogOpen, setAddDialogOpen] = useState(false)

  const handleDragEnd = (result: DropResult) => {
    if (!result.destination) return
    if (result.destination.index === result.source.index) return

    const reorderedLayers = Array.from(layers)
    const [removed] = reorderedLayers.splice(result.source.index, 1)
    reorderedLayers.splice(result.destination.index, 0, removed)
    onLayerReorder(reorderedLayers)
  }

  // Compute diff for the selected layer against the nearest enabled layer below it
  const selectedIndex = layers.findIndex(l => l.id === selectedLayerId)
  const selectedLayer = selectedIndex >= 0 ? layers[selectedIndex] : undefined
  const layerBelow = selectedIndex >= 0
    ? layers.slice(selectedIndex + 1).find(l => l.enabled)
    : undefined
  const selectedDiff = selectedLayer && layerBelow
    ? computeLayerDiff(selectedLayer, layerBelow)
    : undefined

  const about = header.replace(/^\s*#+ ?/gm, '').trim()

  return (
    <Box sx={{ p: 1.5 }}>
      {(about || selectedLayerId === 'header') && (
        <Card
          role="group"
          aria-label="About this program"
          elevation={selectedLayerId === 'header' ? 4 : 1}
          sx={{ cursor: 'pointer', mb: 1.5, border: selectedLayerId === 'header' ? 1.5 : 0, borderColor: 'primary.main' }}
          onClick={() => onLayerSelect('header')}
        >
          <CardContent sx={{ p: 1.25, '&:last-child': { pb: 1.25 } }}>
            <Typography variant="body2" sx={{ fontWeight: 600, fontSize: '0.875rem' }}>
              About
            </Typography>
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ fontSize: '0.7rem', lineHeight: 1.4, whiteSpace: 'pre-line', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 4, WebkitBoxOrient: 'vertical' }}
            >
              {about}
            </Typography>
          </CardContent>
        </Card>
      )}
      <Typography variant="subtitle1" sx={{ fontWeight: 600, fontSize: '0.95rem' }}>
        Layer Stack
      </Typography>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1.25, fontSize: '0.68rem' }}>
        Top layers answer calls first. Drag to reorder; click the eye to hide a layer, or give it a condition.
      </Typography>

      <DragDropContext onDragEnd={handleDragEnd}>
        <Droppable droppableId="layer-stack">
          {(provided, snapshot) => (
            <Box
              {...provided.droppableProps}
              ref={provided.innerRef}
              sx={{
                minHeight: 100,
                bgcolor: snapshot.isDraggingOver ? 'action.hover' : 'transparent',
                borderRadius: 1,
                transition: 'background-color 0.2s',
              }}
            >
              {layers.map((layer, index) => (
                <Draggable
                  key={layer.id}
                  draggableId={layer.id}
                  index={index}
                  isDragDisabled={layer.locked}
                >
                  {(provided, snapshot) => (
                    <div
                      ref={provided.innerRef}
                      {...provided.draggableProps}
                    >
                      <LayerCard
                        layer={layer}
                        isSelected={selectedLayerId === layer.id}
                        errorCount={errorCounts[layer.id] ?? 0}
                        diff={selectedLayerId === layer.id ? selectedDiff : undefined}
                        layerBelowName={selectedLayerId === layer.id ? layerBelow?.name : undefined}
                        onSelect={() => onLayerSelect(layer.id)}
                        onToggle={onLayerToggle}
                        onTogglePreview={onTogglePreview}
                        previewing={previewLayerId === layer.id}
                        conditionState={conditionStates[layer.name]}
                        onConditionChange={onConditionChange}
                        onLockToggle={onLockToggle}
                        onPurityToggle={onPurityToggle}
                        onDelete={onDeleteLayer}
                        isDragging={snapshot.isDragging}
                        dragHandleProps={provided.dragHandleProps}
                      />
                    </div>
                  )}
                </Draggable>
              ))}
              {provided.placeholder}
            </Box>
          )}
        </Droppable>
      </DragDropContext>

      <DiffLegend />

      <Divider sx={{ my: 1.5 }} />

      <Card
        elevation={selectedLayerId === 'main' ? 4 : 1}
        sx={{
          cursor: 'pointer',
          border: selectedLayerId === 'main' ? 1.5 : 0,
          borderColor: 'primary.main',
        }}
        onClick={() => onLayerSelect('main')}
      >
        <CardContent sx={{ p: 1.25, '&:last-child': { pb: 1.25 } }}>
          <Box sx={{ display: 'flex', alignItems: 'center' }}>
            <Typography variant="body2" sx={{ fontWeight: 600, fontSize: '0.875rem', flexGrow: 1 }}>
              Main Expression
            </Typography>
            {(errorCounts.main ?? 0) > 0 && (
              <Box component="span" sx={{ fontSize: '0.65rem', fontWeight: 700, color: 'error.main' }}>
                ● {errorCounts.main}
              </Box>
            )}
          </Box>
          <Typography variant="caption" color="text.secondary" sx={{ fontSize: '0.7rem' }}>
            Entry point — runs on top of the whole stack
          </Typography>
        </CardContent>
      </Card>

      <Button
        fullWidth
        size="small"
        startIcon={<AddIcon sx={{ fontSize: 16 }} />}
        sx={{ mt: 1.5, fontSize: '0.8rem' }}
        variant="outlined"
        onClick={() => setAddDialogOpen(true)}
      >
        Add Layer
      </Button>

      <AddLayerDialog
        open={addDialogOpen}
        onClose={() => setAddDialogOpen(false)}
        onAdd={onAddLayer}
        existingLayerNames={layers.map(l => l.name)}
      />
    </Box>
  )
}

export default LayerStack
