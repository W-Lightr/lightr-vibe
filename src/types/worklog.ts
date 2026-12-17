export interface Todo {
  id: string
  text: string
  status: 'todo' | 'doing' | 'done'
}

export interface Day {
  notes: string
  blockers: string
  plans: string
  items: Todo[]
}
