import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { NODE_TYPE_LABELS } from '../constants/nodeTypes'
import type { KnowledgeData, KnowledgeLink, KnowledgeNode } from '../types/knowledge'

type Props = {
  node?: KnowledgeNode
  data: KnowledgeData
  isAdmin?: boolean
  hasActionBar?: boolean
  glowKey?: number
  glowColor?: string
  glowSymbol?: string
  onEdit: (node: KnowledgeNode) => void
  onDelete: (node: KnowledgeNode) => void
  onAddRelation: () => void
  onDeleteLink: (link: KnowledgeLink) => void
  onSelectRelatedNode: (node: KnowledgeNode) => void
  onOpenExternalLink: (url: string) => void
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
}

function DrawerArrow({ direction }: { direction: 'left' | 'right' | 'up' | 'down' }) {
  const paths = {
    left: 'M11 6 5 12l6 6M5.75 12H19',
    right: 'M13 6l6 6-6 6M5 12h13.25',
    up: 'M6 11l6-6 6 6M12 5.75V19',
    down: 'M6 13l6 6 6-6M12 5v13.25',
  } satisfies Record<'left' | 'right' | 'up' | 'down', string>

  return (
    <svg className="drawer-arrow-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={paths[direction]} />
    </svg>
  )
}

export default function NodeHUD({
  node,
  data,
  isAdmin = false,
  hasActionBar = false,
  onEdit,
  onDelete,
  onAddRelation,
  onDeleteLink,
  onSelectRelatedNode,
  onOpenExternalLink,
  expanded,
  onExpandedChange,
  glowKey,
  glowColor,
  glowSymbol,
}: Props) {
  const [layoutMode, setLayoutMode] = useState<'side' | 'bottom'>('bottom')
  const [glowActive, setGlowActive] = useState(false)
  const previousNodeIdRef = useRef(node?.id)
  const previousLayoutModeRef = useRef(layoutMode)

  // 兩段式進出：選取時標籤先從依附側滑入＋淡入（第一段），點標籤才展開內容
  // （第二段，沿用既有展開動畫）；取消選取沿原路滑出後才卸載。
  // displayNode 讓退場期間仍渲染上一顆節點，不再瞬間消失。
  const [displayNode, setDisplayNode] = useState<KnowledgeNode | undefined>(node)
  const [phase, setPhase] = useState<'entering' | 'shown' | 'leaving'>(node ? 'entering' : 'shown')
  const [fadingNode, setFadingNode] = useState<KnowledgeNode | undefined>()
  const displayNodeRef = useRef(displayNode)
  const phaseRef = useRef(phase)
  const exitTimerRef = useRef<number | undefined>(undefined)
  const labelTimerRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    displayNodeRef.current = displayNode
  }, [displayNode])

  useEffect(() => {
    phaseRef.current = phase
  }, [phase])

  useEffect(() => {
    if (phase !== 'entering') return
    let inner = 0
    const outer = window.requestAnimationFrame(() => {
      inner = window.requestAnimationFrame(() => setPhase('shown'))
    })
    return () => {
      window.cancelAnimationFrame(outer)
      window.cancelAnimationFrame(inner)
    }
  }, [phase])

  useEffect(() => {
    if (node) {
      if (exitTimerRef.current !== undefined) {
        window.clearTimeout(exitTimerRef.current)
        exitTimerRef.current = undefined
      }
      const current = displayNodeRef.current
      if (!current) {
        setDisplayNode(node)
        setPhase('entering')
      } else if (current.id !== node.id) {
        // 切換選取：標籤原地交叉換內容（舊淡出、新淡入），抽屜本體不消失重來。
        if (phaseRef.current === 'shown' || phaseRef.current === 'leaving') {
          setFadingNode(current)
          if (labelTimerRef.current !== undefined) window.clearTimeout(labelTimerRef.current)
          labelTimerRef.current = window.setTimeout(() => setFadingNode(undefined), 240)
        }
        setDisplayNode(node)
        if (phaseRef.current === 'leaving') setPhase('shown')
      } else if (phaseRef.current === 'leaving') {
        setPhase('shown')
      }
    } else if (displayNodeRef.current) {
      setPhase('leaving')
      if (exitTimerRef.current !== undefined) window.clearTimeout(exitTimerRef.current)
      exitTimerRef.current = window.setTimeout(() => {
        exitTimerRef.current = undefined
        setDisplayNode(undefined)
      }, 200)
    }
  }, [node])

  useEffect(
    () => () => {
      if (exitTimerRef.current !== undefined) window.clearTimeout(exitTimerRef.current)
      if (labelTimerRef.current !== undefined) window.clearTimeout(labelTimerRef.current)
    },
    [],
  )

  useEffect(() => {
    if (!glowKey) return
    setGlowActive(true)
    const timer = window.setTimeout(() => setGlowActive(false), 2000)
    return () => {
      window.clearTimeout(timer)
      setGlowActive(false)
    }
  }, [glowKey])

  useEffect(() => {
    const updateLayoutMode = () => {
      const side = window.matchMedia('(min-width: 860px), (orientation: landscape)').matches
      setLayoutMode(side ? 'side' : 'bottom')
    }
    updateLayoutMode()
    window.addEventListener('resize', updateLayoutMode)
    window.addEventListener('orientationchange', updateLayoutMode)
    return () => {
      window.removeEventListener('resize', updateLayoutMode)
      window.removeEventListener('orientationchange', updateLayoutMode)
    }
  }, [])

  useEffect(() => {
    const nodeChanged = previousNodeIdRef.current !== undefined && previousNodeIdRef.current !== node?.id
    const layoutChanged = previousLayoutModeRef.current !== layoutMode
    previousNodeIdRef.current = node?.id
    previousLayoutModeRef.current = layoutMode
    if (nodeChanged || layoutChanged) onExpandedChange(false)
  }, [node?.id, layoutMode, onExpandedChange])

  if (!displayNode) return null

  const viewNode = displayNode
  const relations = data.links.filter((link) => link.source === viewNode.id || link.target === viewNode.id)
  const getNode = (id: string) => data.nodes.find((item) => item.id === id)
  const getTitle = (id: string) => getNode(id)?.title ?? id

  return (
    <aside
      data-gesture-block-3d="true"
      className={`node-drawer presence-anim ${phase !== 'shown' ? 'phase-off' : ''} ${phase === 'leaving' ? 'phase-leaving' : ''} ${expanded ? 'expanded' : 'collapsed'} ${layoutMode === 'side' ? 'side-drawer' : 'bottom-drawer'} ${hasActionBar ? 'with-action-bar' : 'without-action-bar'} ${glowActive ? 'journey-glow' : ''}`}
      style={glowActive && glowColor ? ({ '--journey-color': glowColor } as CSSProperties) : undefined}
    >
      {glowActive && glowSymbol && !expanded ? (
        <span className="drawer-journey-icon" aria-hidden="true">{glowSymbol}</span>
      ) : null}
      <button data-gesture-clickable="true" className="drawer-summary" onClick={() => onExpandedChange(!expanded)} aria-expanded={expanded}>
        <span className="drawer-summary-text">
          <span className={`drawer-label-layer drawer-label-current ${fadingNode ? 'is-swapping' : ''}`} key={viewNode.id}>
            <small>{NODE_TYPE_LABELS[viewNode.type]} / {viewNode.category || '未分類'}</small>
            <strong>{viewNode.title}</strong>
          </span>
          {fadingNode && fadingNode.id !== viewNode.id ? (
            <span className="drawer-label-layer drawer-label-fading" key={`fading-${fadingNode.id}`} aria-hidden="true">
              <small>{NODE_TYPE_LABELS[fadingNode.type]} / {fadingNode.category || '未分類'}</small>
              <strong>{fadingNode.title}</strong>
            </span>
          ) : null}
        </span>
        <span className="drawer-toggle" aria-hidden="true">
          <DrawerArrow direction={layoutMode === 'side' ? (expanded ? 'right' : 'left') : (expanded ? 'down' : 'up')} />
        </span>
      </button>
      <div className="drawer-content" aria-hidden={!expanded}>
        {viewNode.tags?.length ? <div className="tag-row">{viewNode.tags.map((tag) => <span key={tag}>{tag}</span>)}</div> : null}
        <p>{viewNode.description || '尚未加入簡介。'}</p>
        <div className="hud-actions">
          {viewNode.url ? <button data-gesture-clickable="true" data-gesture-href={viewNode.url} onClick={() => onOpenExternalLink(viewNode.url ?? '')}>開啟連結</button> : null}
          {isAdmin ? (
            <>
              <button data-gesture-clickable="true" onClick={() => onEdit(viewNode)}>編輯</button>
              <button data-gesture-clickable="true" onClick={onAddRelation}>新增關聯</button>
              <button data-gesture-clickable="true" className="danger" onClick={() => onDelete(viewNode)}>刪除</button>
            </>
          ) : null}
        </div>
        <div className="relation-list">
          <h3>關聯節點</h3>
          {relations.length === 0 ? <p className="muted">尚無關聯。</p> : relations.map((link) => {
            const other = link.source === viewNode.id ? link.target : link.source
            const relatedNode = getNode(other)
            return (
              <div className="relation-item" key={link.id}>
                <button
                  className="relation-link"
                  type="button"
                  data-gesture-clickable="true"
                  data-gesture-click-sound="handled"
                  disabled={!relatedNode}
                  onClick={() => relatedNode && onSelectRelatedNode(relatedNode)}
                >
                  <span>{getTitle(other)} <small>{link.relation || '相關'}</small></span>
                </button>
                {isAdmin ? <button data-gesture-clickable="true" aria-label="刪除關聯" onClick={() => onDeleteLink(link)}>刪除</button> : null}
              </div>
            )
          })}
        </div>
      </div>
    </aside>
  )
}
