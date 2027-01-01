#include "SetViewLiveLinkReceiver.h"
#include "SetView.h"
#include "Serialization/JsonSerializer.h"
#include "JsonObjectConverter.h"
#include "CineCameraComponent.h"

ASetViewLiveLinkReceiver::ASetViewLiveLinkReceiver()
{
	PrimaryActorTick.bCanEverTick = true;
	ReceiveBuffer.SetNumUninitialized(65535);
}

void ASetViewLiveLinkReceiver::BeginPlay()
{
	Super::BeginPlay();
	StartListening();
}

void ASetViewLiveLinkReceiver::EndPlay(const EEndPlayReason::Type EndPlayReason)
{
	StopListening();
	Super::EndPlay(EndPlayReason);
}

bool ASetViewLiveLinkReceiver::StartListening()
{
	if (ListenSocket)
	{
		StopListening();
	}

	if (ListenPort < 1 || ListenPort > 65535)
	{
		UE_LOG(LogSetView, Error, TEXT("SetView LiveLink: %d is not a UDP port."), ListenPort);
		return false;
	}
	if (ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM) == nullptr)
	{
		UE_LOG(LogSetView, Error, TEXT("SetView LiveLink: no socket subsystem on this platform."));
		return false;
	}

	// Loopback unless asked otherwise: this used to listen on every interface.
	const FIPv4Address Addr = bListenOnAllInterfaces ? FIPv4Address::Any : FIPv4Address::InternalLoopback;
	FIPv4Endpoint Endpoint(Addr, ListenPort);

	ListenSocket = FUdpSocketBuilder(TEXT("SetViewLiveLinkReceiverSocket"))
		.AsNonBlocking()
		.AsReusable()
		.BoundToEndpoint(Endpoint)
		.WithReceiveBufferSize(2 * 1024 * 1024);

	if (ListenSocket)
	{
		UE_LOG(LogSetView, Log, TEXT("SetView LiveLink UDP Server listening on %s"), *Endpoint.ToString());
		return true;
	}

	UE_LOG(LogSetView, Error, TEXT("Failed to create SetView LiveLink UDP Server on port %d"), ListenPort);
	return false;
}

void ASetViewLiveLinkReceiver::StopListening()
{
	if (ListenSocket)
	{
		ListenSocket->Close();
		if (ISocketSubsystem* SocketSubsystem = ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM))
		{
			SocketSubsystem->DestroySocket(ListenSocket);
		}
		ListenSocket = nullptr;
		UE_LOG(LogSetView, Log, TEXT("SetView LiveLink UDP Server stopped."));
	}
}

void ASetViewLiveLinkReceiver::Tick(float DeltaTime)
{
	Super::Tick(DeltaTime);

	if (!ListenSocket) return;
	ISocketSubsystem* SocketSubsystem = ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM);
	if (!SocketSubsystem) return;

	const TSharedRef<FInternetAddr> Sender = SocketSubsystem->CreateInternetAddr();
	uint32 PendingDataSize = 0;
	// Capped: a sender flooding the port used to keep this loop (and the game
	// thread) busy for as long as datagrams kept arriving.
	for (int32 Handled = 0; Handled < FMath::Max(1, MaxPacketsPerTick) && ListenSocket->HasPendingData(PendingDataSize); ++Handled)
	{
		int32 BytesRead = 0;
		if (ListenSocket->RecvFrom(ReceiveBuffer.GetData(), ReceiveBuffer.Num(), BytesRead, *Sender) && BytesRead > 0)
		{
			// Convert exactly BytesRead bytes. UTF8_TO_TCHAR on the raw buffer read
			// to the first NUL, past the datagram into the previous one's bytes.
			const FUTF8ToTCHAR Converted(reinterpret_cast<const ANSICHAR*>(ReceiveBuffer.GetData()), BytesRead);
			ProcessIncomingData(FString(Converted.Length(), Converted.Get()));
		}
	}
}

void ASetViewLiveLinkReceiver::ProcessIncomingData(const FString& JsonString)
{
	TSharedPtr<FJsonObject> JsonObject;
	TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(JsonString);

	if (FJsonSerializer::Deserialize(Reader, JsonObject) && JsonObject.IsValid())
	{
		FSetViewCameraPacket Packet;

		// Schema is encodeLiveLinkCameraPacket() in src/livelink.ts:
		//   { subjectName, transform: { setView: {...},
		//                               unreal: { location, rotation, quaternion } },
		//     camera: { focalLengthMm, apertureTStop, ... }, status: { isRecording, ... } }
		// This used to read camera_name / location / rotation / focal_length / aperture at
		// the top level -- none of which the packet has ever contained -- so every field
		// silently came back empty.
		JsonObject->TryGetStringField(TEXT("subjectName"), Packet.CameraName);

		// transform.unreal is ALREADY in Unreal space: centimetres and Rotator degrees,
		// converted by ueCoords.ts. Do not re-convert here. Keeping the SetView -> Unreal
		// handedness convention in exactly one place is what stopped this pipeline from
		// exporting mirrored scenes; a second copy in C++ would reopen that.
		const TSharedPtr<FJsonObject>* TransformObj = nullptr;
		if (JsonObject->TryGetObjectField(TEXT("transform"), TransformObj) && TransformObj)
		{
			const TSharedPtr<FJsonObject>* UnrealObj = nullptr;
			if ((*TransformObj)->TryGetObjectField(TEXT("unreal"), UnrealObj) && UnrealObj)
			{
				// TryGet + finite: GetNumberField on a missing key logs an error and
				// returns 0, and a NaN would wreck the camera's transform.
				const TSharedPtr<FJsonObject>* LocObj = nullptr;
				const TSharedPtr<FJsonObject>* RotObj = nullptr;
				double X = 0, Y = 0, Z = 0, Pitch = 0, Yaw = 0, Roll = 0;
				if ((*UnrealObj)->TryGetObjectField(TEXT("location"), LocObj) && LocObj &&
					(*UnrealObj)->TryGetObjectField(TEXT("rotation"), RotObj) && RotObj &&
					(*LocObj)->TryGetNumberField(TEXT("x"), X) && (*LocObj)->TryGetNumberField(TEXT("y"), Y) &&
					(*LocObj)->TryGetNumberField(TEXT("z"), Z) &&
					(*RotObj)->TryGetNumberField(TEXT("pitch"), Pitch) && (*RotObj)->TryGetNumberField(TEXT("yaw"), Yaw) &&
					FMath::IsFinite(X) && FMath::IsFinite(Y) && FMath::IsFinite(Z) &&
					FMath::IsFinite(Pitch) && FMath::IsFinite(Yaw))
				{
					(*RotObj)->TryGetNumberField(TEXT("roll"), Roll);
					Packet.Location = FVector(X, Y, Z);
					// FRotator's C++ constructor order is (Pitch, Yaw, Roll).
					Packet.Rotation = FRotator(Pitch, Yaw, FMath::IsFinite(Roll) ? Roll : 0.0);
					Packet.bHasTransform = true;
				}
			}
		}

		const TSharedPtr<FJsonObject>* CameraObj = nullptr;
		if (JsonObject->TryGetObjectField(TEXT("camera"), CameraObj) && CameraObj)
		{
			double FocalLengthMm = 0.0;
			if ((*CameraObj)->TryGetNumberField(TEXT("focalLengthMm"), FocalLengthMm) && FMath::IsFinite(FocalLengthMm) && FocalLengthMm > 0.0)
			{
				Packet.FocalLength = static_cast<float>(FocalLengthMm);
				Packet.bHasFocalLength = true;
			}
			double ApertureTStop = 0.0;
			if ((*CameraObj)->TryGetNumberField(TEXT("apertureTStop"), ApertureTStop) && FMath::IsFinite(ApertureTStop) && ApertureTStop > 0.0)
			{
				Packet.Aperture = static_cast<float>(ApertureTStop);
				Packet.bHasAperture = true;
			}
			double FocusDistanceCm = 0.0;
			if ((*CameraObj)->TryGetNumberField(TEXT("focusDistanceCm"), FocusDistanceCm) && FMath::IsFinite(FocusDistanceCm) && FocusDistanceCm > 0.0)
			{
				Packet.FocusDistanceCm = static_cast<float>(FocusDistanceCm);
				Packet.bHasFocusDistance = true;
			}
		}

		const TSharedPtr<FJsonObject>* StatusObj = nullptr;
		if (JsonObject->TryGetObjectField(TEXT("status"), StatusObj) && StatusObj)
		{
			(*StatusObj)->TryGetBoolField(TEXT("isRecording"), Packet.bIsRecording);
		}

		// The camera packet carries no take name -- metadata is free-form extraProperties,
		// so read it only if the sender chose to put one there. Left empty otherwise
		// rather than filled with a stand-in that would read as real take data.
		const TSharedPtr<FJsonObject>* MetadataObj = nullptr;
		if (JsonObject->TryGetObjectField(TEXT("metadata"), MetadataObj) && MetadataObj)
		{
			(*MetadataObj)->TryGetStringField(TEXT("activeTake"), Packet.ActiveTakeName);
		}

		// IsValid: the camera may have been deleted from the level since it was assigned.
		if (IsValid(TargetCameraActor))
		{
			if (Packet.bHasTransform)
			{
				TargetCameraActor->SetActorLocationAndRotation(Packet.Location, Packet.Rotation);
			}
			if (UCineCameraComponent* CineCamComp = TargetCameraActor->GetCineCameraComponent())
			{
				// Only what arrived: a packet without lens data no longer zeroes the lens.
				if (Packet.bHasFocalLength)
				{
					CineCamComp->SetCurrentFocalLength(Packet.FocalLength);
				}
				if (Packet.bHasAperture)
				{
					CineCamComp->SetCurrentAperture(Packet.Aperture);
				}
				if (Packet.bHasFocusDistance)
				{
					FCameraFocusSettings Focus = CineCamComp->FocusSettings;
					Focus.FocusMethod = ECameraFocusMethod::Manual;
					Focus.ManualFocusDistance = Packet.FocusDistanceCm;
					CineCamComp->SetFocusSettings(Focus);
				}
			}
		}

		OnPacketReceived.Broadcast(Packet);
	}
}
