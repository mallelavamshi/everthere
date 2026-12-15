import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfirmDialog } from '../src/ui/ConfirmDialog';
import { ApiError } from '../src/api';

const setup = (over: Partial<Parameters<typeof ConfirmDialog>[0]> = {}) => {
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(<ConfirmDialog open title="Suspend family" description="They cannot sign in." confirmText="mum@test.local" danger onConfirm={onConfirm} onClose={onClose} {...over} />);
  return { onConfirm, onClose, confirm: () => screen.getByRole('button', { name: 'Confirm' }) };
};

describe('ConfirmDialog', () => {
  it('stays disabled until reason and typed text match', async () => {
    const user = userEvent.setup();
    const { confirm, onConfirm } = setup();
    expect(confirm()).toBeDisabled();
    await user.type(screen.getByLabelText('Why are you doing this?'), 'abcd');
    await user.type(screen.getByLabelText('Type mum@test.local to confirm'), 'MUM@test.local');
    expect(confirm()).toBeDisabled(); // reason too short
    await user.type(screen.getByLabelText('Why are you doing this?'), 'e');
    expect(confirm()).toBeEnabled(); // case-insensitive match
    await user.clear(screen.getByLabelText('Type mum@test.local to confirm'));
    await user.type(screen.getByLabelText('Type mum@test.local to confirm'), 'other');
    expect(confirm()).toBeDisabled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('sends the reason and typed text, then closes', async () => {
    const user = userEvent.setup();
    const { confirm, onConfirm, onClose } = setup();
    await user.type(screen.getByLabelText('Why are you doing this?'), 'Safety concern');
    await user.type(screen.getByLabelText('Type mum@test.local to confirm'), 'mum@test.local');
    await user.click(confirm());
    expect(onConfirm).toHaveBeenCalledWith({ reason: 'Safety concern', confirm: 'mum@test.local' });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('needs only a reason when there is no confirm text', async () => {
    const user = userEvent.setup();
    const { confirm } = setup({ confirmText: undefined });
    expect(screen.queryByText(/to confirm/)).toBeNull();
    await user.type(screen.getByLabelText('Why are you doing this?'), 'because');
    expect(confirm()).toBeEnabled();
  });

  it('shows the server message and stays open on failure', async () => {
    const user = userEvent.setup();
    const { confirm, onClose } = setup({ confirmText: undefined, onConfirm: vi.fn().mockRejectedValue(new ApiError('FORBIDDEN', 'Only owners can do this', 403)) });
    await user.type(screen.getByLabelText('Why are you doing this?'), 'because');
    await user.click(confirm());
    expect(await screen.findByRole('alert')).toHaveTextContent('Only owners can do this');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('renders nothing when closed', () => {
    setup({ open: false });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
