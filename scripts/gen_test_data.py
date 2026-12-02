"""Genera estudios DICOM sintéticos para pruebas (no son datos reales de pacientes)."""
import sys, os, datetime
import numpy as np
import pydicom
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid, CTImageStorage, DigitalXRayImageStorageForPresentation

out = sys.argv[1] if len(sys.argv) > 1 else 'testdata'

def base(sop_class, study_uid, series_uid, modality, series_no, desc):
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = sop_class
    meta.MediaStorageSOPInstanceUID = generate_uid()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds = FileDataset(None, {}, file_meta=meta, preamble=b'\0' * 128)
    ds.SOPClassUID = sop_class
    ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
    ds.PatientName = 'PRUEBA^SINTETICO'
    ds.PatientID = 'TEST0001'
    ds.PatientBirthDate = '19700101'
    ds.PatientSex = 'O'
    ds.StudyInstanceUID = study_uid
    ds.SeriesInstanceUID = series_uid
    ds.StudyDate = '20261202'
    ds.StudyTime = '100000'
    ds.StudyDescription = 'Estudio sintetico de prueba'
    ds.AccessionNumber = 'ACC0001'
    ds.InstitutionName = 'Datos de prueba'
    ds.Modality = modality
    ds.SeriesNumber = series_no
    ds.SeriesDescription = desc
    ds.StudyID = '1'
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = 'MONOCHROME2'
    ds.BitsAllocated = 16
    ds.BitsStored = 16
    ds.HighBit = 15
    return ds

def ct(study_uid, folder, n=80, size=256, spacing=1.2, thick=2.5):
    series_uid = generate_uid()
    for_uid = generate_uid()
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    cx = cy = size / 2
    for i in range(n):
        z = (i - n / 2) * thick
        img = np.full((size, size), -1000, np.float32)
        t = i / n
        body = ((xx - cx) / (size * 0.42)) ** 2 + ((yy - cy) / (size * 0.32)) ** 2 <= 1
        img[body] = 40
        fat = body & (((xx - cx) / (size * 0.39)) ** 2 + ((yy - cy) / (size * 0.29)) ** 2 > 1)
        img[fat] = -90
        lr = 0.10 + 0.06 * np.sin(np.pi * t)
        for sx in (-1, 1):
            lung = ((xx - cx - sx * size * 0.18) / (size * lr)) ** 2 + ((yy - cy + size * 0.02) / (size * 0.2)) ** 2 <= 1
            img[lung] = -850
        heart = ((xx - cx + size * 0.04) / (size * 0.09)) ** 2 + ((yy - cy + size * 0.03) / (size * 0.08)) ** 2 <= 1
        img[heart] = 45 + 150 * (t > 0.4) * (t < 0.7)
        spine = ((xx - cx) / (size * 0.05)) ** 2 + ((yy - cy - size * 0.2) / (size * 0.05)) ** 2 <= 1
        img[spine] = 700
        nodule = ((xx - cx - size * 0.2) ** 2 + (yy - cy) ** 2 + ((i - n * 0.55) * thick / spacing) ** 2) <= (size * 0.025) ** 2
        img[nodule] = 30
        img += np.random.normal(0, 12, img.shape)
        ds = base(CTImageStorage, study_uid, series_uid, 'CT', 2, 'Axial %.1f mm' % thick)
        ds.ImageType = ['ORIGINAL', 'PRIMARY', 'AXIAL']
        ds.InstanceNumber = i + 1
        ds.ImagePositionPatient = [-(size * spacing) / 2, -(size * spacing) / 2, z]
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.SliceLocation = z
        ds.SliceThickness = thick
        ds.PixelSpacing = [spacing, spacing]
        ds.Rows = ds.Columns = size
        ds.PixelRepresentation = 1
        ds.RescaleIntercept = -1024
        ds.RescaleSlope = 1
        ds.WindowCenter = 40
        ds.WindowWidth = 400
        ds.KVP = 120
        ds.FrameOfReferenceUID = for_uid
        ds.PixelData = (img + 1024).astype(np.int16).tobytes()
        ds.save_as(os.path.join(folder, 'CT%04d.dcm' % (i + 1)), enforce_file_format=True)

def dx(study_uid, folder, size=512):
    series_uid = generate_uid()
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    img = np.full((size, size), 300, np.float32)
    chest = ((xx - size / 2) / (size * 0.4)) ** 2 + ((yy - size * 0.55) / (size * 0.45)) ** 2 <= 1
    img[chest] = 1500
    for sx in (-1, 1):
        lung = ((xx - size / 2 - sx * size * 0.17) / (size * 0.13)) ** 2 + ((yy - size * 0.5) / (size * 0.3)) ** 2 <= 1
        img[lung] = 700
    img[np.abs(xx - size / 2) < size * 0.025] = 2600
    img += np.random.normal(0, 30, img.shape)
    ds = base(DigitalXRayImageStorageForPresentation, study_uid, series_uid, 'DX', 1, 'Torax PA')
    ds.InstanceNumber = 1
    ds.Rows = ds.Columns = size
    ds.PixelRepresentation = 0
    ds.BitsStored = 12
    ds.HighBit = 11
    ds.ImagerPixelSpacing = [0.35, 0.35]
    ds.PixelSpacing = [0.35, 0.35]
    ds.WindowCenter = 1400
    ds.WindowWidth = 2600
    ds.PixelData = np.clip(img, 0, 4095).astype(np.uint16).tobytes()
    ds.save_as(os.path.join(folder, 'DX0001.dcm'), enforce_file_format=True)

os.makedirs(out, exist_ok=True)
study = generate_uid()
ct(study, out)
dx(study, out)
print('ok', len(os.listdir(out)), 'archivos en', out)
