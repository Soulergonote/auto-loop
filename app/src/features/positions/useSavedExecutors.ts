import { useState } from 'react'
import { savedExecutors } from '../../config'

/** The executors this browser deployed or pasted, read once per card: the quote taker « Fermer » would use. */
export const useSavedExecutors = () => useState(savedExecutors)[0]
