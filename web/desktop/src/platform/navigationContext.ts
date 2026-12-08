import { createContext, useContext } from 'react'
import type { NavigationWork } from './navigationWork'

export const NavigationWorkContext = createContext<NavigationWork | null>(null)
export const useNavigationWork = () => useContext(NavigationWorkContext)
