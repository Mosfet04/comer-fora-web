// Adaptado de Mosfet04/playgroundOrquestrador (MIT, Copyright (c) 2025 Agno):
// só os tipos que o renderer enxuto usa.
import type { AnchorHTMLAttributes, DetailedHTMLProps, ImgHTMLAttributes } from 'react'

export interface MarkdownRendererProps {
  children?: string
  classname?: string
}

export type AnchorLinkProps = DetailedHTMLProps<
  AnchorHTMLAttributes<HTMLAnchorElement>,
  HTMLAnchorElement
>

export type ImgProps = DetailedHTMLProps<ImgHTMLAttributes<HTMLImageElement>, HTMLImageElement>
