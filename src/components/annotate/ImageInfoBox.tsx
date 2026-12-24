import React from 'react';
import { Typography } from '@mui/material';
import InfoIcon from '@mui/icons-material/Info';
import { useAnnotationStore } from '../../store/annotationStore';
import { isSmallImageDims, SMALL_IMAGE_WARNING_TEXT } from '../../utils/imageSize';
import { FloatingBox, StripButton } from './FloatingBox';

/** Which image this is and how large. Its warning is not a help text, so it always shows. */
const ImageInfoBox: React.FC<{ imageName?: string; disabled?: boolean }> = ({ imageName, disabled }) => {
  const width = useAnnotationStore((s) => s.imageWidth);
  const height = useAnnotationStore((s) => s.imageHeight);
  const size = width && height ? `${width}×${height} px` : '';
  const small = isSmallImageDims(width, height);
  const all = [imageName ?? 'No image', size, small ? SMALL_IMAGE_WARNING_TEXT : ''].filter(Boolean).join('. ');
  return (
    <FloatingBox
      box="info"
      title="Image Information"
      noun="image information"
      side="right"
      role="group"
      aria-label="Image information"
      disabled={disabled}
      strip={<StripButton tool="info" name={`Image info: ${all}`} tooltip={all} side="right" icon={<InfoIcon fontSize="small" />}
        sx={small ? { color: 'warning.main' } : undefined} />}
    >
      <Typography variant="caption" sx={{ px: 1, fontWeight: 600, overflowWrap: 'anywhere' }}>{imageName ?? 'No image'}</Typography>
      {size && <Typography variant="caption" color="text.secondary" sx={{ px: 1, fontSize: '0.68rem' }}>{size}</Typography>}
      {small && (
        <Typography variant="caption" color="warning.main" sx={{ px: 1, fontSize: '0.63rem', lineHeight: 1.3 }}>
          {SMALL_IMAGE_WARNING_TEXT}
        </Typography>
      )}
    </FloatingBox>
  );
};

export default ImageInfoBox;
