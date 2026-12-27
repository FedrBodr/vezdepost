'use client';

import React, { FC } from 'react';
import { ProjectGroupView } from '@gitroom/frontend/components/launches/project.group';
import { useProjectOpen } from '@gitroom/frontend/components/launches/helpers/use.projects';

// For the pages that show the data of one channel: the project of this channel
// stays open, otherwise nothing on the page tells whose data it is. What is
// saved on the device does not change and applies again when the channel is in
// another project.
export const CurrentProjectGroup: FC<
  Omit<Parameters<typeof ProjectGroupView>[0], 'isOpen' | 'toggle'> & {
    current: boolean;
  }
> = ({ current, ...props }) => {
  const { isOpen, toggle } = useProjectOpen(props.project);
  return (
    <ProjectGroupView
      {...props}
      isOpen={current || isOpen}
      toggle={() => !current && toggle()}
    />
  );
};
