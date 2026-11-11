'use client';

import { Close, Content, Description, Overlay, Portal, Root, Title } from '@radix-ui/react-dialog';

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  onConfirm,
  onOpenChange
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Root open={open} onOpenChange={onOpenChange}>
      <Portal>
        <Overlay className="wizard-overlay" />
        <Content className="confirm-dialog">
          <Title asChild><h2>{title}</h2></Title>
          <Description>{description}</Description>
          <div className="confirm-actions">
            <Close asChild><button className="button-secondary" type="button">取消</button></Close>
            <button className="button-danger" type="button" onClick={onConfirm}>{confirmLabel}</button>
          </div>
        </Content>
      </Portal>
    </Root>
  );
}
