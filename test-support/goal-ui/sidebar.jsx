import React from 'react';
import { createRoot } from 'react-dom/client';
import ChatSidebar from '../../src/renderer/components/ChatSidebar.jsx';
import { useGoal } from '../../src/renderer/components/GoalControls.jsx';
import useModels from '../../src/renderer/lib/useModels.js';
import '../../src/renderer/styles/index.css';

const root = createRoot(document.getElementById('root'));
function Sidebar({ session, provider }) {
  const goalState = useGoal(session.id);
  const models = useModels(provider ? window.damon : null, session.id, provider);
  React.useLayoutEffect(() => { window.replaySnapshot = goalState.accept; }, [goalState.accept]);
  return <ChatSidebar session={session} goalState={goalState} models={models}
    messages={[{ id: 'example', role: 'user', text: 'Visible chat message' }]} />;
}
window.openTestChat = (session, provider) => root.render(<Sidebar session={session} provider={provider} />);
