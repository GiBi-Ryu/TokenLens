---
name: 'TokenLens'
description: 'Migrated visual design tokens and aesthetic guidelines deterministically extracted from legacy Hatter project.'
title: 'TokenLens'
version: 1.0.0
generated: true
colors:
  primary: '#10b981'
  on-primary: '#000000'
  primary-hover: '#12d594'
  secondary: '#ffb95f'
  accent: '#f59e0b'
  neutral: '#131315'
  surface: '#1e293b'
  on-surface: '#f8fafc'
  on-surface-variant: '#94a3b8'
  surface-dim: '#0f172a'
  surface-container: '#334155'
  background: '#0f172a'
  text-primary: '#f8fafc'
  text-secondary: '#94a3b8'
  text-muted: '#64748b'
  border: '#334155'
  outline: '#334155'
  border-subtle: '#1e293b'
  error: '#ef4444'
  success: '#10b981'
typography:
  display-lg:
    fontFamily: 'Inter'
    fontSize: 48px
    fontWeight: 700
    lineHeight: 1.2
  display-lg-mobile:
    fontFamily: 'Inter'
    fontSize: 36px
    fontWeight: 700
    lineHeight: 1.25
  headline-lg:
    fontFamily: 'Inter'
    fontSize: 32px
    fontWeight: 700
    lineHeight: 1.25
  headline-md:
    fontFamily: 'Inter'
    fontSize: 28px
    fontWeight: 600
    lineHeight: 1.25
  headline-sm:
    fontFamily: 'Inter'
    fontSize: 24px
    fontWeight: 600
    lineHeight: 1.3
  title-lg:
    fontFamily: 'Inter'
    fontSize: 20px
    fontWeight: 600
    lineHeight: 1.3
  body-md:
    fontFamily: 'Inter'
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.5
  body-sm:
    fontFamily: 'Inter'
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.5
  label-sm:
    fontFamily: 'Inter'
    fontSize: 12px
    fontWeight: 500
    lineHeight: 1.5
rounded:
  sm: 2px
  DEFAULT: 4px
  md: 6px
  lg: 8px
  xl: 12px
  full: 9999px
spacing:
  unit: 8px
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 32px
motion:
  fast:
    duration: 150ms
    timingFunction: ease-out
  standard:
    duration: 250ms
    timingFunction: ease-in-out
---

# Design System Specification

## Overview
Migrated visual design tokens and aesthetic guidelines deterministically extracted from legacy Hatter project.

## Colors
- **Primary**: #10b981
- **On-Primary**: #000000
- **Secondary**: #ffb95f
- **Neutral Surface**: #131315
- **Accent**: #f59e0b

### Color Palette
| Role | Token | Hex | Swatch | Luminance | Usage |
| :--- | :--- | :--- | :---: | :---: | :--- |
| Primary Brand | `colors.primary` | #10b981 | ■ | 0.36 | Main action buttons, active navigation links, branding accents |
| On-Primary | `colors.on-primary` | #000000 | ■ | 0.00 | High-contrast text on primary background |
| Primary Hover | `colors.primary-hover` | #12d594 | ■ | 0.50 | Hover states for primary interactive elements |
| Secondary | `colors.secondary` | #ffb95f | ■ | 0.57 | Auxiliary badges, chips, secondary highlights |
| Neutral Surface | `colors.neutral` | #131315 | ■ | 0.01 | Card surfaces, modal backdrops, containers |
| Accent | `colors.accent` | #f59e0b | ■ | 0.44 | Highlights, focus rings, callouts |
| Surface | `colors.surface` | #1e293b | ■ | 0.02 | Card containers, modal backgrounds |
| Surface Dim | `colors.surface-dim` | #0f172a | ■ | 0.01 | Table headers, secondary card backgrounds |
| Surface Container | `colors.surface-container` | #334155 | ■ | 0.05 | Recessed containers, form input backgrounds |
| Page Background | `colors.background` | #0f172a | ■ | 0.01 | Main viewport canvas background |
| Primary Text | `colors.text-primary` | #f8fafc | ■ | 0.95 | Headings, primary readable content |
| Secondary Text | `colors.text-secondary` | #94a3b8 | ■ | 0.36 | Subtitles, helper text |
| Muted Text | `colors.text-muted` | #64748b | ■ | 0.17 | Placeholder text, disabled labels |
| Border | `colors.border` | #334155 | ■ | 0.05 | Dividers, card borders |
| Border Subtle | `colors.border-subtle` | #1e293b | ■ | 0.02 | Subtle container borders |
| Error | `colors.error` | #ef4444 | ■ | 0.23 | Destructive actions, validation errors |
| Success | `colors.success` | #10b981 | ■ | 0.36 | Positive status confirmation |

## Typography
- **Display Font**: Inter
- **Body Font**: Inter
- **Base Size**: 16px
- **Scale**: 1.25 (Major Third)

### Typography Scale
| Level | Font Family | Size | Weight | Line Height | Tailwind Class | Usage |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Display | Inter | 48px | 700 (Bold) | 1.2 | `text-5xl font-bold` | Hero section headlines |
| Headline | Inter | 28px | 600 (Semibold) | 1.25 | `text-2xl font-semibold` | Page section titles, modal headers |
| Title | Inter | 20px | 600 (Semibold) | 1.3 | `text-xl font-semibold` | Card titles, group headers |
| Body | Inter | 16px | 400 (Regular) | 1.5 | `text-base font-normal` | Main paragraph text, list items |
| Caption | Inter | 12px | 500 (Medium) | 1.5 | `text-xs font-medium` | Timestamps, footnotes, tooltips |

## Layout & Spacing
- **Base Grid**: 8px
- **Canvas Shelf Spacing**: 80px
- **Screen Margins**: 24px

### Spacing & Geometry
- **Base Grid**: 8px baseline (`xs: 4px`, `sm: 8px`, `md: 16px`, `lg: 24px`, `xl: 32px`).
- **Border Radius**: 2px (`rounded-sm`), 4px (`rounded`), 6px (`rounded-md`), 8px (`rounded-lg`), 12px (`rounded-xl`), 9999px (`rounded-full`).

## Elevation & Depth
- **Flat Surface (`shadow-none`)**: Base page canvas and inline cards.
- **Raised Surface (`shadow-sm` / `shadow-md`)**: Interactive cards, dropdown menus, and sticky headers.
- **Overlay Surface (`shadow-xl`)**: Modals, drawers, and floating popovers.

## Shapes
- **Border Radius**: rounded-full (9999px)
- **Card Radius**: rounded-xl (12px)

## Motion & Micro-interaction
- **Fast (`150ms ease-out`)**: Button hover states, focus rings, and toggle switches.
- **Standard (`250ms ease-in-out`)**: Drawer transitions, modal entrances, and tab switches.

## Voice & Content Strategy
- **Clarity First**: Use concise, action-oriented labels for interactive controls and navigation.
- **Consistent Hierarchy**: Pair clear section headings with scannable supporting copy.

## Do's and Don'ts
- **Do**: Use semantic color and spacing tokens from `DESIGN.md` and `tailwind.config.js`.
- **Don't**: Introduce ad-hoc hardcoded hex values or off-grid spacing when a design system token exists.

## Component Guidelines
- **Buttons**: Primary buttons use `bg-primary hover:bg-primary-hover text-white rounded font-medium px-4 py-2`. Secondary buttons use `bg-surface-container hover:bg-surface-dim text-text-primary border border-border rounded px-4 py-2`.
- **Cards**: Surface containers use `bg-surface border border-border rounded-lg p-6`.
- **Inputs**: Form fields use `bg-surface border border-border focus:border-primary text-text-primary rounded px-3 py-2`.
