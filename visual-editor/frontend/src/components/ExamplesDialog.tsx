import React, { useEffect, useState } from 'react'
import { Box, ButtonBase, Dialog, DialogContent, DialogTitle, IconButton, Typography } from '@mui/material'
import CloseIcon from '@mui/icons-material/Close'
import SceneCanvas from './SceneCanvas'
import { EXAMPLE_CATEGORIES, type Example } from '../examples'
import { runProgram } from '../wasm/layerWasm'
import type { Scene } from '../scene'

const CARD_WIDTH = 250

/** One moment of a picture, drawn by running it (a preview run: nothing is saved). */
function Thumbnail({ example }: { example: Example }) {
  const [scene, setScene] = useState<Scene | null>(null)
  useEffect(() => {
    let cancelled = false
    void runProgram(example.source, { preview: true, vars: { t: example.time } }).then(res => {
      if (!cancelled && res.scene) setScene(res.scene)
    })
    return () => {
      cancelled = true
    }
  }, [example])
  return (
    <Box aria-hidden sx={{ width: '100%', aspectRatio: '16 / 9', bgcolor: '#0b0b14', overflow: 'hidden' }}>
      {scene && <SceneCanvas scene={scene} width={CARD_WIDTH * 1.5} fill />}
    </Box>
  )
}

interface ExamplesDialogProps {
  open: boolean
  onClose: () => void
  onOpen: (example: Example) => void
}

const ExamplesDialog: React.FC<ExamplesDialogProps> = ({ open, onClose, onOpen }) => (
  <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth aria-labelledby="examples-title">
    <DialogTitle id="examples-title" sx={{ display: 'flex', alignItems: 'center', pb: 0 }}>
      <Box sx={{ flexGrow: 1 }}>Examples</Box>
      <IconButton onClick={onClose} size="small" aria-label="close">
        <CloseIcon />
      </IconButton>
    </DialogTitle>
    <DialogContent>
      <Typography variant="caption" color="text.secondary">
        Opening an example replaces the current project.
      </Typography>
      {EXAMPLE_CATEGORIES.map(category => (
        <Box key={category.title} component="section" aria-label={category.title} sx={{ mt: 2 }}>
          <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 700, lineHeight: 1.3 }}>
            {category.title}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            {category.description}
          </Typography>
          <Box sx={{ display: 'grid', gap: 1.25, gridTemplateColumns: `repeat(auto-fill, minmax(${CARD_WIDTH}px, 1fr))` }}>
            {category.examples.map(example => (
              <ButtonBase
                key={example.id}
                aria-label={example.title}
                onClick={() => onOpen(example)}
                sx={{
                  // A button centers its content: keep every card's picture and title at the top.
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'stretch',
                  justifyContent: 'flex-start',
                  textAlign: 'left',
                  border: 1,
                  borderColor: 'divider',
                  borderRadius: 1.5,
                  overflow: 'hidden',
                  '&:hover, &:focus-visible': { borderColor: 'primary.main', boxShadow: 2 },
                }}
              >
                {category.pictures && <Thumbnail example={example} />}
                <Box sx={{ px: 1.25, py: 1 }}>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>
                    {example.title}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', lineHeight: 1.35 }}>
                    {example.description}
                  </Typography>
                </Box>
              </ButtonBase>
            ))}
          </Box>
        </Box>
      ))}
    </DialogContent>
  </Dialog>
)

export default ExamplesDialog
